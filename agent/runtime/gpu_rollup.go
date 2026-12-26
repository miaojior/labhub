package runtime

import (
	"time"

	"icps-labhub/agent/hardware"
	"icps-labhub/protocol"
)

type gpuMetrics struct{ core, bandwidth, memory, encoder, decoder weighted }

func (m *gpuMetrics) add(seconds float64, core, bandwidth *uint32, memory *uint64, encoder, decoder *uint32) {
	observe(&m.core, core, seconds)
	observe(&m.bandwidth, bandwidth, seconds)
	observe(&m.memory, memory, seconds)
	observe(&m.encoder, encoder, seconds)
	observe(&m.decoder, decoder, seconds)
}

func (m weighted) metric() *protocol.WeightedMetric {
	if m.seconds == 0 {
		return nil
	}
	return &protocol.WeightedMetric{Integral: m.integral, Seconds: m.seconds}
}

type gpuProcessTotal struct {
	gpuMetrics
	last        time.Time
	memoryAtEnd *uint64
}

type gpuWindow struct {
	gpuMetrics
	latest    hardware.GPUFrame
	minute    protocol.GPUMinute
	seconds   float64
	processes map[hardware.ProcessIdentity]*gpuProcessTotal
	users     map[uint32]*protocol.GPUUserMinute
}

type gpuKey struct {
	uuid  string
	start time.Time
}

type gpuWindows map[gpuKey]*gpuWindow

func (windows gpuWindows) add(f hardware.GPUFrame) {
	key := gpuKey{f.UUID, f.Timestamp.UTC().Truncate(time.Minute)}
	w := windows[key]
	if w == nil {
		w = &gpuWindow{processes: make(map[hardware.ProcessIdentity]*gpuProcessTotal), users: make(map[uint32]*protocol.GPUUserMinute)}
		windows[key] = w
	}
	seconds := f.ObservedSeconds
	w.seconds += seconds
	w.gpuMetrics.add(seconds, f.GPUUtilization, f.MemoryUtilization, f.MemoryUsed, f.EncoderUtilization, f.DecoderUtilization)
	if f.Timestamp.After(w.latest.Timestamp) {
		w.latest = f
		w.latest.Processes = nil
		w.minute.SampledAtNs = f.Timestamp.UnixNano()
	}
	if f.MemoryUsed != nil {
		if f.Timestamp.UnixNano() > w.minute.MemorySampledAtNs {
			w.minute.MemorySampledAtNs = f.Timestamp.UnixNano()
			w.minute.LastMemoryUsed = f.MemoryUsed
		}
		if w.minute.MemoryMax == nil || *f.MemoryUsed > *w.minute.MemoryMax {
			w.minute.MemoryMax = f.MemoryUsed
		}
	}
	for _, p := range f.Processes {
		total := w.processes[p.ProcessIdentity]
		if total == nil {
			total = &gpuProcessTotal{}
			w.processes[p.ProcessIdentity] = total
		}
		total.add(seconds, p.SMUtilization, p.MemoryUtilization, p.MemoryUsed, p.EncoderUtilization, p.DecoderUtilization)
		if f.Timestamp.After(total.last) {
			total.last = f.Timestamp
			total.memoryAtEnd = p.MemoryUsed
		}
	}
	w.attribute(f)
}

type frameShare struct {
	processes, core, bandwidth float64
	memory                     uint64
	encoder, decoder           *float64
}

func integrate(target **float64, value *uint32, seconds float64) {
	if value != nil {
		if *target == nil {
			*target = new(float64)
		}
		**target += float64(*value) * seconds
	}
}

// Compute nonlinear shares on each frame, before reducing it to a minute.
// A missing activity reading and a measured zero have different meanings.
func (w *gpuWindow) attribute(f hardware.GPUFrame) {
	complete := f.ProcessCount != nil && *f.ProcessCount == len(f.Processes)
	coreKnown, bandwidthKnown := true, true
	var total frameShare
	shares := make(map[uint32]*frameShare)
	for _, p := range f.Processes {
		if p.MemoryUsed == nil {
			complete = false
			continue
		}
		if *p.MemoryUsed == 0 {
			continue
		}
		u := shares[p.UID]
		if u == nil {
			u = &frameShare{}
			shares[p.UID] = u
		}
		u.processes++
		total.processes++
		u.memory += *p.MemoryUsed
		total.memory += *p.MemoryUsed
		if p.SMUtilization == nil {
			coreKnown = false
		} else {
			u.core += float64(*p.SMUtilization)
			total.core += float64(*p.SMUtilization)
		}
		if p.MemoryUtilization == nil {
			bandwidthKnown = false
		} else {
			u.bandwidth += float64(*p.MemoryUtilization)
			total.bandwidth += float64(*p.MemoryUtilization)
		}
		integrate(&u.encoder, p.EncoderUtilization, f.ObservedSeconds)
		integrate(&u.decoder, p.DecoderUtilization, f.ObservedSeconds)
	}
	seconds := f.ObservedSeconds
	if len(shares) > 0 {
		w.minute.OccupiedSeconds += seconds
	} else if complete {
		w.minute.IdleSeconds += seconds
	}
	if !complete {
		return
	}
	for uid, u := range shares {
		stats := w.users[uid]
		if stats == nil {
			stats = &protocol.GPUUserMinute{Uid: uid}
			w.users[uid] = stats
		}
		stats.OccupiedSeconds += seconds
		stats.MemoryEquivalentSeconds += seconds * float64(u.memory) / float64(total.memory)
		stats.MemoryIntegral += seconds * float64(u.memory)
		stats.MemoryMax = max(stats.MemoryMax, u.memory)
		activity := func(known bool, part, sum float64, equivalent, observed *float64) {
			if len(shares) > 1 && !known {
				return
			}
			*observed += seconds
			if sum == 0 {
				*equivalent += seconds * u.processes / total.processes
			} else {
				*equivalent += seconds * part / sum
			}
		}
		activity(coreKnown, u.core, total.core, &stats.CoreEquivalentSeconds, &stats.CoreObservedSeconds)
		activity(bandwidthKnown, u.bandwidth, total.bandwidth, &stats.BandwidthEquivalentSeconds, &stats.BandwidthObservedSeconds)
		if u.encoder != nil {
			if stats.EncoderIntegral == nil {
				stats.EncoderIntegral = new(float64)
			}
			*stats.EncoderIntegral += *u.encoder
		}
		if u.decoder != nil {
			if stats.DecoderIntegral == nil {
				stats.DecoderIntegral = new(float64)
			}
			*stats.DecoderIntegral += *u.decoder
		}
	}
}

func (windows gpuWindows) finish(end time.Time) []*protocol.GPUFrame {
	var out []*protocol.GPUFrame
	for key, w := range windows {
		if key.start.Add(time.Minute).After(end) {
			continue
		}
		frame := encodeGPU(w.latest)
		frame.TimeNs = key.start.UnixNano()
		frame.ObservedSeconds = w.seconds
		frame.GpuUtilization = mean[uint32](w.core)
		frame.MemoryUtilization = mean[uint32](w.bandwidth)
		frame.MemoryUsed = mean[uint64](w.memory)
		frame.EncoderUtilization = mean[uint32](w.encoder)
		frame.DecoderUtilization = mean[uint32](w.decoder)
		m := &w.minute
		frame.Minute = m
		m.Core = w.core.metric()
		m.Bandwidth = w.bandwidth.metric()
		m.Memory = w.memory.metric()
		m.Encoder = w.encoder.metric()
		m.Decoder = w.decoder.metric()
		for _, u := range w.users {
			m.Users = append(m.Users, u)
		}
		for identity, p := range w.processes {
			item := &protocol.GPUProcess{Process: process(identity), MemoryUsed: mean[uint64](p.memory),
				SmUtilization: mean[uint32](p.core), MemoryUtilization: mean[uint32](p.bandwidth),
				EncoderUtilization: mean[uint32](p.encoder), DecoderUtilization: mean[uint32](p.decoder)}
			if p.last.Equal(w.latest.Timestamp) {
				item.PresentAtEnd = true
				item.LastMemoryUsed = p.memoryAtEnd
			}
			frame.Processes = append(frame.Processes, item)
		}
		out = append(out, frame)
		delete(windows, key)
	}
	return out
}
