package hardware

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// RunCPU reads cumulative CPU counters and emits delta windows. PSS runs on a
// separate timer so a large address-space scan does not delay CPU sampling.
func RunCPU(ctx context.Context, cfg CPUConfig, emit func([]CPUHost, []CPUProcess)) error {
	if cfg.Interval <= 0 || cfg.Window <= 0 || cfg.PSSInterval <= 0 {
		return errors.New("CPU sample, CPU window, and PSS sample intervals must be positive")
	}
	clock, err := readProcClock("/proc")
	if err != nil {
		return fmt.Errorf("initialize Linux CPU collector: %w", err)
	}
	return clock.runCPU(ctx, cfg, emit)
}

func (clock procClock) runCPU(ctx context.Context, cfg CPUConfig, emit func([]CPUHost, []CPUProcess)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	started := time.Now()
	previous, err := clock.readCPU(started)
	if err != nil {
		return fmt.Errorf("read initial CPU counters: %w", err)
	}

	current := newCPUWindow(windowStart(started, cfg.Window))
	current.add(clock, cpuSnapshot{}, previous)
	memorySamples := make(chan memoryScan, 1)
	go clock.runMemory(ctx, cfg.PSSInterval, memorySamples)
	var pending memoryWindows
	if cfg.Window == cfg.PSSInterval {
		pending = make(memoryWindows)
	}
	lastAttempt := started

	for {
		windowEnd := current.host.Timestamp.Add(cfg.Window)
		nextSample := windowStart(lastAttempt, cfg.Interval).Add(cfg.Interval)
		due := minTime(windowEnd, nextSample)
		timer := time.NewTimer(time.Until(due))
		wait := true
		for wait {
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case memory := <-memorySamples:
				pending.submit(&current, memory, emit)
			case <-timer.C:
				wait = false
			}
		}

		at := time.Now()
		lastAttempt = at
		sample, readErr := clock.readCPU(at)
		// A delayed sweep can miss a whole window. Reinitialize the CPU counters
		// in that case instead of charging the gap to the older window.
		if readErr == nil && at.Before(windowEnd.Add(cfg.Window)) {
			current.add(clock, previous, sample)
		}
		if !at.Before(windowEnd) {
			current.host.WindowEnd = windowEnd
			select {
			case memory := <-memorySamples:
				pending.submit(&current, memory, emit)
			default:
			}
			current.emit(emit)
			current = newCPUWindow(windowStart(at, cfg.Window))
			pending.mergeInto(&current, emit)
			if readErr == nil {
				current.add(clock, cpuSnapshot{}, sample)
			}
		}
		if readErr != nil {
			// Skip the failed observation and keep any earlier counter baseline
			// only while it belongs to the open window.
			if previous.at.Before(current.host.Timestamp) {
				previous = cpuSnapshot{}
			}
			continue
		}
		previous = sample
	}
}

// Align windows to natural wall time in Asia/Shanghai (+08:00 for current
// observations) on hosts which may be configured with a different timezone.
func windowStart(at time.Time, period time.Duration) time.Time {
	const offset = 8 * time.Hour
	return at.UTC().Add(offset).Truncate(period).Add(-offset)
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

type cpuSnapshot struct {
	at        time.Time
	cores     int
	ticks     [8]uint64
	processes map[ProcessIdentity]procStat
}

func (c procClock) readCPU(at time.Time) (cpuSnapshot, error) {
	data, err := os.ReadFile(filepath.Join(c.root, "stat"))
	if err != nil {
		return cpuSnapshot{}, err
	}
	sample := cpuSnapshot{at: at, processes: make(map[ProcessIdentity]procStat)}
	for line := range strings.SplitSeq(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		switch {
		case fields[0] == "cpu":
			if len(fields) < 5 {
				return cpuSnapshot{}, errors.New("incomplete /proc/stat CPU counters")
			}
			for i, field := range fields[1:min(len(fields), 9)] {
				value, err := strconv.ParseUint(field, 10, 64)
				if err != nil {
					return cpuSnapshot{}, fmt.Errorf("read /proc/stat CPU counter %q: %w", field, err)
				}
				sample.ticks[i] = value
			}
		case strings.HasPrefix(fields[0], "cpu"):
			if _, err := strconv.ParseUint(fields[0][3:], 10, 32); err == nil {
				sample.cores++
			}
		}
	}
	if sample.cores == 0 {
		return cpuSnapshot{}, errors.New("missing logical CPU counters in /proc/stat")
	}
	pids, err := c.pids()
	if err != nil {
		return cpuSnapshot{}, err
	}
	for _, pid := range pids {
		dir := c.processDir(pid)
		stat, err := readProcStat(dir)
		if err != nil {
			continue
		}
		if id, ok := c.identity(pid, dir, stat); ok {
			sample.processes[id] = stat
		}
	}
	return sample, nil
}

type cpuWindow struct {
	host      CPUHost
	processes map[ProcessIdentity]CPUProcess
}

func newCPUWindow(start time.Time) cpuWindow {
	return cpuWindow{host: CPUHost{Timestamp: start}, processes: make(map[ProcessIdentity]CPUProcess)}
}

func (w *cpuWindow) add(c procClock, previous, current cpuSnapshot) {
	w.host.CPUCount = current.cores
	seconds := current.at.Sub(previous.at).Seconds()
	validDelta := previous.cores > 0 && seconds > 0
	if validDelta {
		w.host.ObservedSeconds += seconds
		counters := [...]*uint64{
			&w.host.CPUUser, &w.host.CPUNice, &w.host.CPUSystem, &w.host.CPUIdle,
			&w.host.CPUIOWait, &w.host.CPUIRQ, &w.host.CPUSoftIRQ, &w.host.CPUSteal,
		}
		for i, counter := range counters {
			// Linux iowait can decrease even on a running system.
			if current.ticks[i] >= previous.ticks[i] {
				*counter += c.nanos(current.ticks[i] - previous.ticks[i])
			}
		}
	}
	for id, stat := range current.processes {
		row, exists := w.processes[id]
		if !exists {
			row = CPUProcess{ProcessIdentity: id, Timestamp: w.host.Timestamp}
		}
		row.ThreadCountMax = max(row.ThreadCountMax, stat.threads)
		if prior, ok := previous.processes[id]; validDelta && ok && stat.user >= prior.user && stat.sys >= prior.sys {
			row.ObservedSeconds += seconds
			row.CPUUser += c.nanos(stat.user - prior.user)
			row.CPUSystem += c.nanos(stat.sys - prior.sys)
		}
		w.processes[id] = row
	}
}

func (w *cpuWindow) mergeMemory(sample memoryScan) {
	if sample.host.MemorySampleTime != nil {
		w.host.MemorySampleTime = sample.host.MemorySampleTime
		w.host.MemoryObservedSeconds = sample.host.MemoryObservedSeconds
		w.host.MemoryTotal, w.host.MemoryAvailable = sample.host.MemoryTotal, sample.host.MemoryAvailable
		w.host.MemoryFree, w.host.MemoryCached = sample.host.MemoryFree, sample.host.MemoryCached
		w.host.MemoryBuffers = sample.host.MemoryBuffers
		w.host.SwapTotal, w.host.SwapFree = sample.host.SwapTotal, sample.host.SwapFree
	}
	for _, memory := range sample.processes {
		row, ok := w.processes[memory.ProcessIdentity]
		if !ok {
			row = CPUProcess{ProcessIdentity: memory.ProcessIdentity, Timestamp: w.host.Timestamp}
		}
		row.MemorySampleTime = memory.MemorySampleTime
		row.MemoryObservedSeconds = memory.MemoryObservedSeconds
		row.MemoryPSS, row.SwapPSS = memory.MemoryPSS, memory.SwapPSS
		w.processes[memory.ProcessIdentity] = row
	}
}

func (w cpuWindow) emit(emit func([]CPUHost, []CPUProcess)) {
	processes := make([]CPUProcess, 0, len(w.processes))
	for _, row := range w.processes {
		processes = append(processes, row)
	}
	emit([]CPUHost{w.host}, processes)
}
