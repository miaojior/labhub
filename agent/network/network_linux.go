//go:build linux && (amd64 || arm64)

package network

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"sync"
	"time"

	"github.com/cilium/ebpf"
	"github.com/cilium/ebpf/btf"
	"github.com/cilium/ebpf/link"
	"golang.org/x/sys/unix"
)

// Run tracks socket I/O and emits completed aggregation windows until ctx is
// canceled. The final call can contain partial windows.
func Run(ctx context.Context, cfg Config, emit func([]Sample)) error {
	if err := cfg.setDefaults(); err != nil {
		return err
	}
	if emit == nil {
		return fmt.Errorf("network collector requires a sample callback")
	}
	if ctx.Err() != nil {
		return nil
	}
	proc, err := os.OpenRoot("/proc")
	if err != nil {
		return fmt.Errorf("open /proc for network process metadata: %w", err)
	}
	defer proc.Close()
	probes, err := loadProbes(cfg)
	if err != nil {
		return err
	}
	defer probes.collection.Close()
	defer probes.detach()

	timer := time.NewTicker(cfg.PollInterval)
	defer timer.Stop()
	aggregate := newAggregator(cfg.AggregationInterval)
	domains := newDomainResolver(domainCacheCapacity, ptrQueueCapacity)
	dns, err := startDomainProbes(domains)
	if err != nil {
		slog.Warn("network getaddrinfo probes unavailable, using reverse lookup", "error", err)
	}
	defer func() { dns.close() }()
	lookupCtx, cancelLookups := context.WithCancel(ctx)
	var lookups sync.WaitGroup
	for range ptrWorkers {
		lookups.Go(func() { domains.resolvePTR(lookupCtx, net.DefaultResolver.LookupAddr) })
	}
	defer func() {
		cancelLookups()
		lookups.Wait()
	}()
	for {
		select {
		case <-ctx.Done():
			// Detach before draining the current slice so the final snapshot
			// does not race with callbacks for new socket operations.
			probes.detach()
			dns.close()
			dns = nil
			return probes.collect(proc, cfg, domains, aggregate, emit, true)
		case <-timer.C:
			if err := probes.collect(proc, cfg, domains, aggregate, emit, false); err != nil {
				if pending := aggregate.flush(time.Time{}, true); len(pending) != 0 {
					domains.enrich(pending)
					emit(pending)
				}
				return err
			}
		}
	}
}

type socketProbes struct {
	collection *ebpf.Collection
	links      []link.Link
	dropped    uint64
}

func loadProbes(cfg Config) (*socketProbes, error) {
	kernelTypes, err := btf.LoadKernelSpec()
	if err != nil {
		return nil, fmt.Errorf("network collector requires kernel BTF: %w", err)
	}
	spec, err := ebpf.LoadCollectionSpecFromReader(bytes.NewReader(socketObject))
	if err != nil {
		return nil, fmt.Errorf("read embedded network probes: %w", err)
	}
	spec.Maps["connections"].MaxEntries = cfg.MapCapacity
	if err := spec.Variables["poll_ns"].Set(uint64(cfg.PollInterval)); err != nil {
		return nil, fmt.Errorf("set network polling period: %w", err)
	}
	if err := spec.Variables["window_ns"].Set(uint64(cfg.AggregationInterval)); err != nil {
		return nil, fmt.Errorf("set network aggregation period: %w", err)
	}
	var ipv6Types *btf.Spec
	var checkedIPv6Module bool
	for name, program := range spec.Programs {
		var fn *btf.Func
		err := kernelTypes.TypeByName(program.AttachTo, &fn)
		ipv6 := name == "send_v6" || name == "recv_v6"
		if ipv6 && errors.Is(err, btf.ErrNotFound) {
			if !checkedIPv6Module {
				ipv6Types, _ = btf.LoadKernelModuleSpec("ipv6")
				checkedIPv6Module = true
			}
			if ipv6Types != nil {
				err = ipv6Types.TypeByName(program.AttachTo, &fn)
			}
		}
		if err == nil {
			continue
		}
		if !errors.Is(err, btf.ErrNotFound) || name == "send_v4" || name == "recv_v4" {
			return nil, fmt.Errorf("find required tracing target %s: %w", program.AttachTo, err)
		}
		if ipv6 {
			slog.Warn("network IPv6 tracing target absent from kernel BTF", "target", program.AttachTo)
		}
		delete(spec.Programs, name)
	}
	programOptions := ebpf.ProgramOptions{KernelTypes: kernelTypes}
	if ipv6Types != nil {
		programOptions.ExtraRelocationTargets = []*btf.Spec{ipv6Types}
	}
	probeCollection, err := ebpf.NewCollectionWithOptions(spec, ebpf.CollectionOptions{
		Programs: programOptions,
	})
	if err != nil {
		return nil, fmt.Errorf("load network eBPF programs: %w", err)
	}
	p := &socketProbes{collection: probeCollection}
	clock, _, err := measureClock(cfg.Location)
	if err == nil {
		err = p.setClock(clock)
	}
	if err != nil {
		probeCollection.Close()
		return nil, fmt.Errorf("calibrate network window clock: %w", err)
	}
	for name, program := range probeCollection.Programs {
		probe, err := link.AttachTracing(link.TracingOptions{Program: program})
		if err != nil {
			p.detach()
			probeCollection.Close()
			return nil, fmt.Errorf("attach network probe %s: %w", name, err)
		}
		p.links = append(p.links, probe)
	}
	return p, nil
}

func (p *socketProbes) detach() {
	for _, probe := range p.links {
		if err := probe.Close(); err != nil {
			slog.Warn("close network tracing link", "error", err)
		}
	}
	p.links = nil
}

func measureClock(loc *time.Location) (kernelClock, uint64, error) {
	before := time.Now()
	var stamp unix.Timespec
	if err := unix.ClockGettime(unix.CLOCK_MONOTONIC, &stamp); err != nil {
		return kernelClock{}, 0, err
	}
	wall := before.Add(time.Since(before) / 2)
	_, zone := wall.In(loc).Zone()
	monotonic := stamp.Nano()
	return kernelClock{uint64(wall.UnixNano() - monotonic), int64(zone) * int64(time.Second)}, uint64(monotonic), nil
}

func (p *socketProbes) setClock(clock kernelClock) error {
	return p.collection.Maps["clock_calibration"].Put(uint32(0), clock)
}

func (p *socketProbes) collect(proc *os.Root, cfg Config, domains *domainResolver, aggregate *aggregator, emit func([]Sample), all bool) error {
	clock, monotonic, err := measureClock(cfg.Location)
	if err != nil {
		return fmt.Errorf("read network clock: %w", err)
	}
	if !all {
		if err := p.setClock(clock); err != nil {
			return fmt.Errorf("update network clock calibration: %w", err)
		}
	}
	slice := monotonic / uint64(cfg.PollInterval)
	if slice > 0 {
		slice--
	}
	if err := p.drain(proc, slice, cfg, domains, aggregate, all); err != nil {
		return err
	}
	var dropped uint64
	if err := p.collection.Maps["dropped_operations"].Lookup(uint32(0), &dropped); err != nil {
		return fmt.Errorf("read network dropped operation count: %w", err)
	}
	if dropped != p.dropped {
		slog.Warn("network map could not aggregate socket operations", "dropped_since_last_poll", dropped-p.dropped, "map_capacity", cfg.MapCapacity)
		p.dropped = dropped
	}
	watermark := time.Unix(0, int64(clock.Offset+slice*uint64(cfg.PollInterval))).In(cfg.Location)
	// Keep completed windows briefly so PTR work queued on the last slice
	// can finish without holding up the socket map drain.
	watermark = watermark.Add(-ptrLookupTimeout)
	if batch := aggregate.flush(watermark, all); len(batch) > 0 {
		domains.enrich(batch)
		emit(batch)
	}
	return nil
}

func (p *socketProbes) drain(proc *os.Root, before uint64, cfg Config, domains *domainResolver, aggregate *aggregator, all bool) error {
	connections := p.collection.Maps["connections"]
	// The kernel only inserts or increments while iterating. Delete after
	// scanning to avoid restarting iteration on an already deleted key.
	var retired []kernelConnection
	var previous any
	for {
		var key kernelConnection
		if err := connections.NextKey(previous, &key); errors.Is(err, ebpf.ErrKeyNotExist) {
			break
		} else if err != nil {
			return fmt.Errorf("scan network eBPF map: %w", err)
		}
		if all || key.Slice < before {
			retired = append(retired, key)
		}
		previous = key
	}

	programs := make(map[kernelProcess]program)
	for _, key := range retired {
		var count counters
		if err := connections.LookupAndDelete(key, &count); errors.Is(err, ebpf.ErrKeyNotExist) {
			continue
		} else if err != nil {
			return fmt.Errorf("drain network eBPF map: %w", err)
		}
		local := endpointAddr(key.Family, key.Local, true)
		remote := endpointAddr(key.Family, key.Remote, key.RemoteKnown != 0)
		if cfg.excludes(local, remote) {
			continue
		}
		if !all {
			domains.request(remote)
		}
		s := Sample{
			Timestamp: time.Unix(0, int64(key.WindowStart)).In(cfg.Location),
			SendBytes: count.SendBytes, RecvBytes: count.RecvBytes,
			SendOps: count.SendOps, RecvOps: count.RecvOps,
			UID: key.UID, PID: key.Process[0].PID, PPID: key.Process[1].PID, GPPID: key.Process[2].PID,
			Family: key.Family, Protocol: key.Protocol, NetNS: uint64(key.NetNS),
			LPort: key.LPort, RPort: key.RPort,
			LAddr: endpointText(local), RAddr: endpointText(remote),
		}
		var ancestry [3]program
		var birth [3]uint64
		for i, identity := range key.Process {
			if identity.PID == 0 {
				continue
			}
			info, ok := programs[identity]
			if !ok {
				info = readProgram(proc, identity)
				programs[identity] = info
			}
			ancestry[i], birth[i] = info, identity.Birth
		}
		s.Name, s.Exe, s.Cmdline = ancestry[0].name, ancestry[0].exe, ancestry[0].cmdline
		s.PName, s.PExe, s.PCmdline = ancestry[1].name, ancestry[1].exe, ancestry[1].cmdline
		s.GPName, s.GPExe, s.GPCmdline = ancestry[2].name, ancestry[2].exe, ancestry[2].cmdline
		if err := aggregate.add(s, birth); err != nil {
			return err
		}
	}
	return nil
}
