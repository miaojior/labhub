//go:build linux && (amd64 || arm64)

package network

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cilium/ebpf"
	"github.com/cilium/ebpf/link"
	"github.com/cilium/ebpf/ringbuf"
)

type domainProbes struct {
	collection *ebpf.Collection
	reader     *ringbuf.Reader
	entry, ret link.Link
	done       chan struct{}
}

func startDomainProbes(resolver *domainResolver) (_ *domainProbes, err error) {
	libc, err := domainLibc()
	if err != nil {
		return nil, err
	}
	executable, err := link.OpenExecutable(libc)
	if err != nil {
		return nil, fmt.Errorf("open glibc for getaddrinfo: %w", err)
	}
	spec, err := ebpf.LoadCollectionSpecFromReader(bytes.NewReader(domainObject))
	if err != nil {
		return nil, fmt.Errorf("read embedded domain probes: %w", err)
	}
	if runtime.GOARCH == "arm64" {
		if err := spec.Variables["arm64_regs"].Set(uint32(1)); err != nil {
			return nil, fmt.Errorf("set getaddrinfo arm64 register layout: %w", err)
		}
	}
	collection, err := ebpf.NewCollection(spec)
	if err != nil {
		return nil, fmt.Errorf("load getaddrinfo probes: %w", err)
	}
	p := &domainProbes{collection: collection}
	defer func() {
		if err != nil {
			p.close()
		}
	}()
	p.reader, err = ringbuf.NewReader(collection.Maps["domain_events"])
	if err != nil {
		return nil, fmt.Errorf("open getaddrinfo events: %w", err)
	}
	p.ret, err = executable.Uretprobe("getaddrinfo", collection.Programs["domain_return"], nil)
	if err != nil {
		return nil, fmt.Errorf("attach getaddrinfo return to %s: %w", libc, err)
	}
	p.entry, err = executable.Uprobe("getaddrinfo", collection.Programs["domain_enter"], nil)
	if err != nil {
		return nil, fmt.Errorf("attach getaddrinfo entry to %s: %w", libc, err)
	}
	p.done = make(chan struct{})
	go p.read(resolver)
	return p, nil
}

func domainLibc() (string, error) {
	multiarch := "x86_64-linux-gnu"
	if runtime.GOARCH == "arm64" {
		multiarch = "aarch64-linux-gnu"
	}
	for _, dir := range []string{
		filepath.Join("/usr/lib", multiarch), filepath.Join("/lib", multiarch),
		"/usr/lib64", "/lib64", "/usr/lib", "/lib",
	} {
		path := filepath.Join(dir, "libc.so.6")
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path, nil
		}
	}
	return "", fmt.Errorf("find glibc libc.so.6 for %s", runtime.GOARCH)
}

func (p *domainProbes) read(resolver *domainResolver) {
	defer close(p.done)
	var record ringbuf.Record
	for {
		if err := p.reader.ReadInto(&record); err != nil {
			if !errors.Is(err, ringbuf.ErrClosed) && !errors.Is(err, ringbuf.ErrFlushed) {
				slog.Warn("read getaddrinfo events", "error", err)
			}
			return
		}
		resolver.observeEvent(record.RawSample)
	}
}

func (p *domainProbes) close() {
	if p == nil {
		return
	}
	for _, probe := range []link.Link{p.entry, p.ret} {
		if probe != nil {
			if err := probe.Close(); err != nil {
				slog.Warn("close getaddrinfo probe", "error", err)
			}
		}
	}
	if p.done != nil {
		if err := p.reader.Flush(); err != nil {
			_ = p.reader.Close()
		}
		<-p.done
	}
	if p.reader != nil {
		_ = p.reader.Close()
	}
	p.collection.Close()
}
