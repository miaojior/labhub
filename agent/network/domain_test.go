package network

import (
	"context"
	"encoding/binary"
	"net"
	"net/netip"
	"testing"
	"testing/synctest"
	"time"
)

func TestDomainUsesLatestForwardNameForMappedAddress(t *testing.T) {
	domains := newDomainResolver(2, 2)
	ip := netip.MustParseAddr("192.0.2.42")
	domains.observe(ip, "first.example")
	domains.observe(ip, "latest.example.")
	domains.observe(ip, "192.0.2.42")
	batch := []Sample{{RAddr: "::ffff:192.0.2.42"}, {RAddr: "192.0.2.42"}, {LAddr: "192.0.2.42"}}
	domains.enrich(batch)
	if batch[0].Domain != "latest.example" || batch[1].Domain != "latest.example" || batch[2].Domain != "" {
		t.Fatalf("unexpected domain assignments: %+v", batch)
	}
}

func TestDomainCachesPTRAndPrefersForwardResult(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		domains := newDomainResolver(4, 4)
		ctx, stop := context.WithCancel(context.Background())
		defer stop()
		var queries []string
		go domains.resolvePTR(ctx, func(_ context.Context, ip string) ([]string, error) {
			queries = append(queries, ip)
			if ip == "192.0.2.42" {
				return []string{"reverse.example."}, nil
			}
			return nil, &net.DNSError{Err: "no such host", Name: ip, IsNotFound: true}
		})
		ip := netip.MustParseAddr("192.0.2.42")
		missing := netip.MustParseAddr("2001:db8::5")
		for range 2 {
			domains.request(ip)
			domains.request(missing)
			synctest.Wait()
		}
		batch := []Sample{{RAddr: ip.String()}, {RAddr: missing.String()}}
		domains.enrich(batch)
		if batch[0].Domain != "reverse.example" || batch[1].Domain != "" {
			t.Fatalf("wrong PTR assignments: %+v", batch)
		}
		if len(queries) != 2 || queries[0] != ip.String() || queries[1] != missing.String() {
			t.Fatalf("wanted one reverse lookup per address, got %v", queries)
		}
		domains.observe(ip, "forward.example")
		domains.enrich(batch)
		if batch[0].Domain != "forward.example" {
			t.Fatalf("PTR overrode a forward name: %q", batch[0].Domain)
		}
	})
}

func TestForwardDomainCacheEvictsLeastRecentlyUsedAddress(t *testing.T) {
	domains := newDomainResolver(2, 2)
	a := netip.MustParseAddr("192.0.2.1")
	b := netip.MustParseAddr("192.0.2.2")
	c := netip.MustParseAddr("192.0.2.3")
	domains.observe(a, "first.example")
	domains.observe(b, "second.example")
	touch := []Sample{{RAddr: a.String()}}
	domains.enrich(touch)
	domains.observe(c, "third.example")
	batch := []Sample{{RAddr: a.String()}, {RAddr: b.String()}, {RAddr: c.String()}}
	domains.enrich(batch)
	if batch[0].Domain != "first.example" || batch[1].Domain != "" || batch[2].Domain != "third.example" {
		t.Fatalf("wrong cache eviction: %+v", batch)
	}
}

func TestPTRRecoversFromTemporaryResolverFailure(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		domains := newDomainResolver(1, 1)
		ctx, stop := context.WithCancel(context.Background())
		defer stop()
		attempts := 0
		go domains.resolvePTR(ctx, func(_ context.Context, ip string) ([]string, error) {
			attempts++
			if attempts == 1 {
				return nil, &net.DNSError{Err: "temporary timeout", Name: ip, IsTimeout: true}
			}
			return []string{"recovered.example."}, nil
		})
		ip := netip.MustParseAddr("192.0.2.42")
		domains.request(ip)
		synctest.Wait()
		domains.request(ip)
		synctest.Wait()
		if attempts != 1 {
			t.Fatalf("retried a transient error without backoff: %d attempts", attempts)
		}
		time.Sleep(time.Minute)
		domains.request(ip)
		synctest.Wait()
		batch := []Sample{{RAddr: ip.String()}}
		domains.enrich(batch)
		if attempts != 2 || batch[0].Domain != "recovered.example" {
			t.Fatalf("did not recover from the transient resolver failure: %d attempts, %+v", attempts, batch)
		}
	})
}

func TestForwardProbeEventDecodesIPv6(t *testing.T) {
	raw := make([]byte, 276)
	copy(raw[:16], netip.MustParseAddr("2001:db8::5").AsSlice())
	binary.LittleEndian.PutUint32(raw[16:20], 10)
	copy(raw[20:], "query.example\x00unused")
	domains := newDomainResolver(1, 1)
	domains.observeEvent(raw[:20])
	domains.observeEvent(raw)
	batch := []Sample{{RAddr: "2001:db8::5"}}
	domains.enrich(batch)
	if batch[0].Domain != "query.example" {
		t.Fatalf("wrong probe domain: %q", batch[0].Domain)
	}
}
