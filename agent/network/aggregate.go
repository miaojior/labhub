package network

import (
	"fmt"
	"math"
	"time"
)

type aggregationKey struct {
	identity Sample
	birth    [3]uint64
}

type counters struct {
	SendBytes uint64
	RecvBytes uint64
	SendOps   uint64
	RecvOps   uint64
}

type aggregator struct {
	interval time.Duration
	windows  map[time.Time]map[aggregationKey]counters
}

func newAggregator(interval time.Duration) *aggregator {
	return &aggregator{interval: interval, windows: make(map[time.Time]map[aggregationKey]counters)}
}

func (a *aggregator) add(s Sample, birth [3]uint64) error {
	delta := counters{s.SendBytes, s.RecvBytes, s.SendOps, s.RecvOps}
	s.SendBytes, s.RecvBytes, s.SendOps, s.RecvOps = 0, 0, 0, 0
	groups := a.windows[s.Timestamp]
	key := aggregationKey{s, birth}
	current := groups[key]

	// Check each input before subtraction so an oversized kernel count cannot
	// underflow the remaining capacity. Panel stores the counters as BIGINT.
	if exceedsLimit(current.SendBytes, delta.SendBytes) ||
		exceedsLimit(current.RecvBytes, delta.RecvBytes) ||
		exceedsLimit(current.SendOps, delta.SendOps) ||
		exceedsLimit(current.RecvOps, delta.RecvOps) ||
		exceedsLimit(current.SendOps+current.RecvOps, delta.SendOps+delta.RecvOps) {
		return fmt.Errorf("network counters exceed BIGINT for UID %d, PID %d in window %s", s.UID, s.PID, s.Timestamp)
	}
	if groups == nil {
		groups = make(map[aggregationKey]counters)
		a.windows[s.Timestamp] = groups
	}
	groups[key] = counters{
		SendBytes: current.SendBytes + delta.SendBytes,
		RecvBytes: current.RecvBytes + delta.RecvBytes,
		SendOps:   current.SendOps + delta.SendOps,
		RecvOps:   current.RecvOps + delta.RecvOps,
	}
	return nil
}

func exceedsLimit(current, delta uint64) bool {
	return delta > math.MaxInt64 || current > math.MaxInt64-delta
}

func (a *aggregator) flush(watermark time.Time, all bool) []Sample {
	var batch []Sample
	for start, groups := range a.windows {
		if !all && windowEnd(start, a.interval).After(watermark) {
			continue
		}
		for key, total := range groups {
			s := key.identity
			s.SendBytes, s.RecvBytes = total.SendBytes, total.RecvBytes
			s.SendOps, s.RecvOps = total.SendOps, total.RecvOps
			batch = append(batch, s)
		}
		delete(a.windows, start)
	}
	return batch
}

func windowEnd(start time.Time, interval time.Duration) time.Time {
	year, month, day := start.Date()
	nextDay := time.Date(year, month, day+1, 0, 0, 0, 0, start.Location())
	end := start.Add(interval)
	if nextDay.Before(end) {
		return nextDay
	}
	return end
}
