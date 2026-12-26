// Package runtime coordinates independent collection and batch output.
package runtime

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	goruntime "runtime"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	"icps-labhub/agent/config"
	"icps-labhub/agent/disk"
	"icps-labhub/agent/filesystem"
	"icps-labhub/agent/hardware"
	"icps-labhub/agent/network"
	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

type pendingBatch struct {
	mu                    sync.Mutex
	batch                 *protocol.Batch
	gpu                   gpuWindows
	gpuThrough            time.Time
	bytes, dropped, limit int
}

func appendSamples[T any, M proto.Message](pending *pendingBatch, rows []T, encode func(T) M, put func(*protocol.Batch, M)) {
	pending.mu.Lock()
	defer pending.mu.Unlock()
	for _, row := range rows {
		message := encode(row)
		// The repeated field tag and length prefix take at most 6 bytes on configured batches.
		size := proto.Size(message) + 6
		if pending.bytes+size > pending.limit {
			pending.dropped++
			continue
		}
		put(pending.batch, message)
		pending.bytes += size
	}
}

func (p *pendingBatch) setFilesystems(snapshot *protocol.FilesystemSnapshot) {
	p.mu.Lock()
	defer p.mu.Unlock()
	oldSize := 0
	if p.batch.Filesystems != nil {
		oldSize = proto.Size(p.batch.Filesystems) + 6
	}
	newSize := proto.Size(snapshot) + 6
	if p.bytes-oldSize+newSize > p.limit {
		p.dropped++
		return
	}
	p.batch.Filesystems = snapshot
	p.bytes += newSize - oldSize
}

func (p *pendingBatch) collectGPU(frames []hardware.GPUFrame) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, f := range frames {
		// A slow NVML call can finish after its minute has already shipped.
		if f.Timestamp.Before(p.gpuThrough) {
			f.Timestamp = time.Now().UTC()
		}
		p.gpu.add(f)
	}
}

func (p *pendingBatch) take(at time.Time) (*protocol.Batch, int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.gpuThrough = at.Truncate(time.Minute)
	for _, frame := range p.gpu.finish(p.gpuThrough) {
		size := proto.Size(frame) + 6
		if p.bytes+size > p.limit {
			p.dropped++
			continue
		}
		p.batch.Gpu = append(p.batch.Gpu, frame)
		p.bytes += size
	}
	batch, dropped := p.batch, p.dropped
	p.batch = &protocol.Batch{}
	p.bytes, p.dropped = 0, 0
	return batch, dropped
}

func nextBoundary(now time.Time, interval time.Duration) time.Time {
	_, offset := now.Zone()
	shift := time.Duration(offset) * time.Second
	return now.Add(shift).Truncate(interval).Add(interval - shift)
}

func Run(ctx context.Context, cfg config.Config, logger *slog.Logger) error {
	if goruntime.GOOS != "linux" {
		return errors.New("ICPS Agent requires Linux")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		return err
	}
	connection, err := dial(cfg)
	if err != nil {
		return fmt.Errorf("configure gRPC: %w", err)
	}
	defer connection.Close()
	identity := &protocol.Identity{Uuid: cfg.UUID, DisplayName: cfg.DisplayName}
	alerts := &alertBuffer{}
	alertBudget := min(1024, cfg.MaxBatchBytes/4)
	pending := &pendingBatch{batch: &protocol.Batch{}, gpu: make(gpuWindows), limit: cfg.MaxBatchBytes - alertBudget}
	remote := make(chan *protocol.Batch, 1)
	local := make(chan *protocol.Batch, 1)
	var workers sync.WaitGroup
	launch := func(name string, run func() error) {
		workers.Go(func() {
			if err := run(); err != nil && ctx.Err() == nil {
				alerts.add(name, alert.CollectorStopped)
				logger.Error("worker stopped", "worker", name, "error", err)
			}
		})
	}
	workers.Go(func() {
		reportBatches(ctx, cfg, identity, protocol.NewTelemetryClient(connection), remote, alerts, logger)
	})
	if cfg.LocalStorage.Enabled {
		workers.Go(func() { archiveBatches(ctx, cfg, loc, local, alerts, logger) })
	}
	if cfg.Network.Enabled {
		launch("network", func() error {
			netConfig := network.Config{MapCapacity: cfg.Network.MapCapacity, PollInterval: cfg.Network.PollInterval.Value(),
				AggregationInterval: cfg.Network.Window.Value(), Location: loc}
			remote, err := config.AddressPrefixes(cfg.Network.ExcludeRemoteAddresses)
			if err != nil {
				return err
			}
			local, err := config.AddressPrefixes(cfg.Network.ExcludeLocalAddresses)
			if err != nil {
				return err
			}
			netConfig.ExcludeRemoteAddresses = remote
			netConfig.ExcludeLocalAddresses = local
			return network.Run(ctx, netConfig, func(rows []network.Sample) {
				appendSamples(pending, rows, encodeNetwork, func(b *protocol.Batch, n *protocol.NetworkSample) { b.Network = append(b.Network, n) })
			})
		})
	}
	if cfg.GPU.Enabled {
		launch("gpu", func() error {
			return hardware.RunGPU(ctx, hardware.GPUConfig{Interval: cfg.GPU.Interval.Value()}, pending.collectGPU)
		})
	}
	if cfg.CPU.Enabled {
		launch("cpu_memory", func() error {
			cpuConfig := hardware.CPUConfig{Interval: cfg.CPU.Interval.Value(), Window: cfg.CPU.Window.Value(), PSSInterval: cfg.CPU.PSSInterval.Value()}
			windows := make(cpuWindows)
			return hardware.RunCPU(ctx, cpuConfig, func(host []hardware.CPUHost, processes []hardware.CPUProcess) {
				users, details := windows.collect(host, processes)
				appendSamples(pending, host, encodeCPUHost, func(b *protocol.Batch, h *protocol.CPUHost) { b.CpuHosts = append(b.CpuHosts, h) })
				appendSamples(pending, users, func(u *protocol.CPUUserMinute) *protocol.CPUUserMinute { return u }, func(b *protocol.Batch, u *protocol.CPUUserMinute) { b.CpuUsers = append(b.CpuUsers, u) })
				appendSamples(pending, details, encodeCPUProcess, func(b *protocol.Batch, p *protocol.CPUProcess) { b.CpuProcesses = append(b.CpuProcesses, p) })
			})
		})
	}
	if cfg.Disk.Enabled {
		launch("disk", func() error {
			diskConfig := disk.Config{IndexPath: cfg.Disk.IndexPath, SnapshotInterval: cfg.Disk.SnapshotInterval.Value(), DebounceInterval: cfg.Disk.DebounceInterval.Value(),
				IncrementalInterval: cfg.Disk.IncrementalInterval.Value(), FullInterval: cfg.Disk.FullInterval.Value(),
				Nice: cfg.Disk.Nice, IOIdle: cfg.Disk.IOIdle, Logf: func(format string, args ...any) { logger.Warn(fmt.Sprintf(format, args...)) },
				Infof:       func(format string, args ...any) { logger.Info(fmt.Sprintf(format, args...)) },
				ReportIssue: func(code alert.Code) { alerts.add("disk", code) }}
			return disk.Run(ctx, diskConfig, diskAccounts, func(rows []disk.Sample) {
				appendSamples(pending, rows, encodeDisk, func(b *protocol.Batch, d *protocol.DiskSample) { b.Disk = append(b.Disk, d) })
			})
		})
	}
	if cfg.Filesystems.Enabled {
		launch("filesystems", func() error {
			return filesystem.Run(ctx, logger, func() { alerts.add("filesystems", alert.MountsReadFailed) }, func(at time.Time, samples []filesystem.Sample) {
				pending.setFilesystems(encodeFilesystems(at, samples))
			})
		})
	}
	var accounts []*protocol.Account
	var accountsMu sync.RWMutex
	workers.Go(func() {
		ticker := time.NewTicker(cfg.AccountInterval.Value())
		defer ticker.Stop()
		for {
			lookup, stop := context.WithTimeout(ctx, cfg.RequestTimeout.Value())
			found, err := systemAccounts(lookup)
			stop()
			if err == nil {
				accountsMu.Lock()
				accounts = wireAccounts(found)
				accountsMu.Unlock()
			} else if ctx.Err() == nil {
				alerts.add("accounts", alert.AccountsReadFailed)
				logger.Warn("read user identities", "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
	for ctx.Err() == nil {
		now := time.Now().In(loc)
		timer := time.NewTimer(nextBoundary(now, cfg.ReportInterval.Value()).Sub(now))
		select {
		case <-ctx.Done():
			timer.Stop()
		case t := <-timer.C:
			batch, dropped := pending.take(t)
			batch.ProcessWindows = true
			batch.Identity, batch.SentAtNs = identity, t.UnixNano()
			accountsMu.RLock()
			batch.Accounts = accounts
			accountsMu.RUnlock()
			if dropped > 0 {
				alerts.add("reporting", alert.BatchDropped)
				logger.Warn("collected rows exceeded batch memory limit", "dropped", dropped)
			}
			batch.Alerts = alerts.snapshot(alertBudget)
			if len(batch.Alerts) > 0 && proto.Size(batch) > cfg.MaxBatchBytes {
				batch.Alerts = nil
				batch.Alerts = alerts.snapshot(cfg.MaxBatchBytes - proto.Size(batch))
			}
			if cfg.LocalStorage.Enabled {
				select {
				case local <- batch:
				default:
					alerts.add("archive", alert.ArchiveFailed)
					logger.Warn("local archive worker busy; dropped batch")
				}
			}
			select {
			case remote <- batch:
			default:
				alerts.add("reporting", alert.BatchDropped)
				logger.Warn("remote report worker busy; dropped batch")
			}
		}
	}
	workers.Wait()
	return nil
}
