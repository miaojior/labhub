package runtime

import (
	"math"
	"time"

	"icps-labhub/agent/hardware"
	"icps-labhub/protocol"
)

const processPeriod = 5 * time.Minute

type weighted struct {
	integral, seconds float64
}

func observe[T uint32 | uint64](m *weighted, value *T, seconds float64) {
	if value != nil {
		m.integral += float64(*value) * seconds
		m.seconds += seconds
	}
}

func mean[T uint32 | uint64](m weighted) *T {
	if m.seconds == 0 {
		return nil
	}
	value := T(math.Round(m.integral / m.seconds))
	return &value
}

func addCount(total **uint64, value uint64) {
	if *total == nil {
		*total = new(uint64)
	}
	**total += value
}

type processTotal struct {
	cpu       hardware.CPUProcess
	pss, swap weighted
}

type cpuWindows map[time.Time]map[hardware.ProcessIdentity]*processTotal

// User totals leave with each sample. Only per-process drill-down waits for
// the five-minute boundary, so a PSS peak is measured across concurrent PIDs.
func (windows cpuWindows) collect(hosts []hardware.CPUHost, rows []hardware.CPUProcess) ([]*protocol.CPUUserMinute, []hardware.CPUProcess) {
	users := make(map[uint32]*protocol.CPUUserMinute)
	var through time.Time
	for _, h := range hosts {
		if h.WindowEnd.After(through) {
			through = h.WindowEnd
		}
	}
	for _, r := range rows {
		u := users[r.UID]
		if u == nil {
			u = &protocol.CPUUserMinute{TimeNs: r.Timestamp.Truncate(time.Minute).UnixNano(), Uid: r.UID}
			users[r.UID] = u
		}
		if r.ObservedSeconds > 0 {
			addCount(&u.CpuUser, r.CPUUser)
			addCount(&u.CpuSystem, r.CPUSystem)
		}
		if r.MemorySampleTime != nil && r.MemoryObservedSeconds > 0 {
			if u.Memory == nil {
				u.Memory = &protocol.ProcessMemory{TimeNs: r.MemorySampleTime.UnixNano(), ObservedSeconds: r.MemoryObservedSeconds}
			}
			if r.MemoryPSS != nil {
				addCount(&u.Memory.Pss, *r.MemoryPSS)
			}
			if r.SwapPSS != nil {
				addCount(&u.Memory.SwapPss, *r.SwapPSS)
			}
		}
		start := r.Timestamp.UTC().Truncate(processPeriod)
		if windows[start] == nil {
			windows[start] = make(map[hardware.ProcessIdentity]*processTotal)
		}
		p := windows[start][r.ProcessIdentity]
		if p == nil {
			p = &processTotal{cpu: hardware.CPUProcess{ProcessIdentity: r.ProcessIdentity, Timestamp: start}}
			windows[start][r.ProcessIdentity] = p
		}
		c := &p.cpu
		c.ObservedSeconds += r.ObservedSeconds
		c.CPUUser += r.CPUUser
		c.CPUSystem += r.CPUSystem
		c.ThreadCountMax = max(c.ThreadCountMax, r.ThreadCountMax)
		if r.MemorySampleTime != nil {
			c.MemorySampleTime = r.MemorySampleTime
			c.MemoryObservedSeconds += r.MemoryObservedSeconds
			observe(&p.pss, r.MemoryPSS, r.MemoryObservedSeconds)
			observe(&p.swap, r.SwapPSS, r.MemoryObservedSeconds)
		}
	}
	totals := make([]*protocol.CPUUserMinute, 0, len(users))
	for _, u := range users {
		totals = append(totals, u)
	}
	var details []hardware.CPUProcess
	for start, processes := range windows {
		if start.Add(processPeriod).After(through) {
			continue
		}
		for _, p := range processes {
			p.cpu.MemoryPSS = mean[uint64](p.pss)
			p.cpu.SwapPSS = mean[uint64](p.swap)
			details = append(details, p.cpu)
		}
		delete(windows, start)
	}
	return totals, details
}
