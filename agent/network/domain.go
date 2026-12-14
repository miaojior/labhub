package network

import (
	"bytes"
	"container/list"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const (
	domainCacheCapacity = 131072
	ptrWorkers          = 8
	ptrQueueCapacity    = 512
	ptrLookupTimeout    = 2 * time.Second
	ptrFailureBackoff   = time.Minute
)

type domainResolver struct {
	mu       sync.Mutex
	forward  domainCache
	reverse  domainCache
	pending  map[netip.Addr]struct{}
	requests chan netip.Addr
}

func newDomainResolver(cacheCapacity, queueCapacity int) *domainResolver {
	return &domainResolver{
		forward:  newDomainCache(cacheCapacity),
		reverse:  newDomainCache(cacheCapacity),
		pending:  make(map[netip.Addr]struct{}),
		requests: make(chan netip.Addr, queueCapacity),
	}
}

func (r *domainResolver) observe(addr netip.Addr, name string) {
	name = domainName(name)
	addr = addr.Unmap()
	if name == "" || !addr.IsValid() || addr.IsUnspecified() {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.forward.put(domainCacheEntry{addr: addr, name: name})
}

func (r *domainResolver) observeEvent(raw []byte) {
	// The C event uses a 16-byte address, a 32-bit family and a 256-byte
	// NUL-terminated hostname.
	if len(raw) < 276 {
		return
	}
	family := binary.LittleEndian.Uint32(raw[16:20])
	if family != 2 && family != 10 {
		return
	}
	host, _, _ := bytes.Cut(raw[20:276], []byte{0})
	r.observe(endpointAddr(uint16(family), [16]byte(raw[:16]), true), string(host))
}

func (r *domainResolver) request(addr netip.Addr) {
	if r == nil || !addr.IsValid() {
		return
	}
	addr = addr.Unmap()
	if addr.IsUnspecified() {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.cached(addr); ok {
		return
	}
	if _, ok := r.pending[addr]; ok {
		return
	}
	select {
	case r.requests <- addr:
		r.pending[addr] = struct{}{}
	default:
		// Traffic collection keeps running when the lookup queue is full.
	}
}

func (r *domainResolver) resolvePTR(ctx context.Context, lookup func(context.Context, string) ([]string, error)) {
	for {
		select {
		case <-ctx.Done():
			return
		case addr := <-r.requests:
			if ctx.Err() != nil {
				return
			}
			r.mu.Lock()
			_, hasForward := r.forward.get(addr)
			if hasForward {
				delete(r.pending, addr)
			}
			r.mu.Unlock()
			if hasForward {
				continue
			}
			query, cancel := context.WithTimeout(ctx, ptrLookupTimeout)
			names, err := lookup(query, addr.String())
			cancel()
			entry := domainCacheEntry{addr: addr}
			if len(names) != 0 {
				entry.name = domainName(names[0])
			}
			var dnsErr *net.DNSError
			if entry.name == "" && err != nil && (!errors.As(err, &dnsErr) || !dnsErr.IsNotFound) {
				entry.expires = time.Now().Add(ptrFailureBackoff)
			}
			r.mu.Lock()
			r.reverse.put(entry)
			delete(r.pending, addr)
			r.mu.Unlock()
		}
	}
}

func (r *domainResolver) enrich(batch []Sample) {
	if r == nil {
		return
	}
	names := make(map[netip.Addr]string)
	for i := range batch {
		addr, err := netip.ParseAddr(batch[i].RAddr)
		if err != nil {
			continue
		}
		addr = addr.Unmap()
		name, ok := names[addr]
		if !ok {
			r.mu.Lock()
			name, _ = r.cached(addr)
			r.mu.Unlock()
			names[addr] = name
		}
		batch[i].Domain = name
	}
}

// cached requires r.mu and treats a completed negative lookup as a cache hit.
func (r *domainResolver) cached(addr netip.Addr) (string, bool) {
	if name, ok := r.forward.get(addr); ok {
		return name, true
	}
	return r.reverse.get(addr)
}

func domainName(name string) string {
	name = strings.TrimSuffix(strings.TrimSpace(name), ".")
	if _, err := netip.ParseAddr(name); err == nil {
		return ""
	}
	return validText(name)
}

type domainCacheEntry struct {
	addr    netip.Addr
	name    string
	expires time.Time
}

type domainCache struct {
	capacity int
	byAddr   map[netip.Addr]*list.Element
	order    list.List
}

func newDomainCache(capacity int) domainCache {
	return domainCache{capacity: capacity, byAddr: make(map[netip.Addr]*list.Element)}
}

func (c *domainCache) get(addr netip.Addr) (string, bool) {
	entry := c.byAddr[addr]
	if entry == nil {
		return "", false
	}
	value := entry.Value.(domainCacheEntry)
	if !value.expires.IsZero() && !time.Now().Before(value.expires) {
		delete(c.byAddr, addr)
		c.order.Remove(entry)
		return "", false
	}
	c.order.MoveToFront(entry)
	return value.name, true
}

func (c *domainCache) put(value domainCacheEntry) {
	if entry := c.byAddr[value.addr]; entry != nil {
		entry.Value = value
		c.order.MoveToFront(entry)
		return
	}
	c.byAddr[value.addr] = c.order.PushFront(value)
	if len(c.byAddr) > c.capacity {
		oldest := c.order.Back()
		delete(c.byAddr, oldest.Value.(domainCacheEntry).addr)
		c.order.Remove(oldest)
	}
}
