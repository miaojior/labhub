package hardware

import "time"

type gpuMemory struct {
	pid  int
	used *uint64
}

func gpuProcessMemory(groups ...[]gpuMemory) map[int]*uint64 {
	byPID := make(map[int]*uint64)
	for _, group := range groups {
		for _, process := range group {
			used, exists := byPID[process.pid]
			// Compute and graphics may report the same process allocation.
			// Keep the largest known value instead of adding the allocations.
			if !exists || (process.used != nil && (used == nil || *process.used > *used)) {
				byPID[process.pid] = process.used
			}
		}
	}
	return byPID
}

// Layout of NVIDIA's nvmlProcessUtilizationSample_t on Linux LP64.
type nvmlActivity struct {
	pid                          uint32
	_                            uint32
	timestamp                    uint64
	sm, memory, encoder, decoder uint32
}

func gpuActivityCutoff(now time.Time) uint64 {
	// NVML timestamps use epoch microseconds. Keep a native driver's recent
	// record visible when polling faster than NVML produces fresh samples.
	return uint64(max(now.Add(-time.Second).UnixMicro(), 0))
}

func latestGPUActivity(samples []nvmlActivity, cutoff uint64) map[int]nvmlActivity {
	latest := make(map[int]nvmlActivity)
	for _, sample := range samples {
		if sample.timestamp <= cutoff || sample.pid == 0 {
			continue
		}
		pid := int(sample.pid)
		if previous := latest[pid]; sample.timestamp > previous.timestamp {
			latest[pid] = sample
		}
	}
	return latest
}

func optionalPercent(value uint32) *uint32 {
	if value <= 100 {
		return &value
	}
	return nil
}
