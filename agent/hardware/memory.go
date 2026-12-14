package hardware

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type memoryScan struct {
	start     time.Time
	host      CPUHost
	processes []CPUProcess
}

// memoryWindows holds results that arrived before the CPU collector opened
// their window. A nil map indicates independent PSS and CPU periods.
type memoryWindows map[time.Time]memoryScan

func (pending memoryWindows) submit(window *cpuWindow, memory memoryScan, emit func([]CPUHost, []CPUProcess)) {
	start := window.host.Timestamp
	switch {
	case pending == nil || memory.start.Before(start):
		memory.emit(emit)
	case memory.start.Equal(start):
		window.mergeMemory(memory)
	default:
		pending[memory.start] = memory
	}
}

func (pending memoryWindows) mergeInto(window *cpuWindow, emit func([]CPUHost, []CPUProcess)) {
	for start, memory := range pending {
		if !start.After(window.host.Timestamp) {
			delete(pending, start)
			pending.submit(window, memory, emit)
		}
	}
}

func (c procClock) runMemory(ctx context.Context, interval time.Duration, out chan<- memoryScan) {
	for ctx.Err() == nil {
		at := time.Now().UTC()
		start := windowStart(at, interval)
		next := start.Add(interval)
		// Each instantaneous value represents the remainder of its configured
		// period. The initial partial window cannot represent time before startup.
		memory := c.readMemory(ctx, at, next.Sub(at).Seconds())
		memory.start = start
		select {
		case <-ctx.Done():
			return
		case out <- memory:
		}
		timer := time.NewTimer(time.Until(next))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (memory memoryScan) emit(emit func([]CPUHost, []CPUProcess)) {
	var hosts []CPUHost
	if memory.host.MemorySampleTime != nil {
		hosts = append(hosts, memory.host)
	}
	if len(hosts) != 0 || len(memory.processes) != 0 {
		emit(hosts, memory.processes)
	}
}

func (c procClock) readMemory(ctx context.Context, at time.Time, seconds float64) memoryScan {
	var result memoryScan
	if data, err := os.ReadFile(filepath.Join(c.root, "meminfo")); err == nil {
		host := CPUHost{Timestamp: at, MemoryObservedSeconds: seconds, MemorySampleTime: &at}
		fields := map[string]**uint64{
			"MemTotal": &host.MemoryTotal, "MemAvailable": &host.MemoryAvailable,
			"MemFree": &host.MemoryFree, "Cached": &host.MemoryCached, "Buffers": &host.MemoryBuffers,
			"SwapTotal": &host.SwapTotal, "SwapFree": &host.SwapFree,
		}
		if readProcKBytes(data, fields) {
			result.host = host
		}
	}
	pids, _ := c.pids()
	for _, pid := range pids {
		if ctx.Err() != nil {
			break
		}
		dir := c.processDir(pid)
		stat, err := readProcStat(dir)
		if err != nil {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, "smaps_rollup"))
		if err != nil {
			continue
		}
		row := CPUProcess{Timestamp: at, MemorySampleTime: &at, MemoryObservedSeconds: seconds}
		if !readProcKBytes(data, map[string]**uint64{"Pss": &row.MemoryPSS, "SwapPss": &row.SwapPSS}) {
			continue
		}
		id, ok := c.identity(pid, dir, stat)
		if !ok {
			continue
		}
		if fresh, err := readProcStat(dir); err != nil || fresh.start != stat.start {
			continue
		}
		row.ProcessIdentity = id
		result.processes = append(result.processes, row)
	}
	return result
}

func readProcKBytes(data []byte, fields map[string]**uint64) bool {
	readAny := false
	for line := range strings.SplitSeq(string(data), "\n") {
		key, rest, found := strings.Cut(line, ":")
		if target, tracked := fields[key]; found && tracked {
			columns := strings.Fields(rest)
			if len(columns) != 2 || columns[1] != "kB" {
				continue
			}
			kib, err := strconv.ParseUint(columns[0], 10, 64)
			if err == nil && kib <= math.MaxInt64/1024 {
				bytes := kib * 1024
				*target = &bytes
				readAny = true
			}
		}
	}
	return readAny
}
