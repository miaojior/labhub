//go:build linux && (amd64 || arm64)

package hardware

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/ebitengine/purego"
)

const (
	nvmlSuccess          = 0
	nvmlNotSupported     = 3
	nvmlNotFound         = 6
	nvmlInsufficientSize = 7
)

type nvmlMemory struct{ total, free, used uint64 }
type nvmlUtilization struct{ gpu, memory uint32 }

// Layouts from NVIDIA's nvml.h. The v2 and v3 queries both use the
// nvmlProcessInfo_v2_t structure on supported Linux drivers.
type nvmlProcessV1 struct {
	pid  uint32
	_    uint32
	used uint64
}

type nvmlProcessV2 struct {
	nvmlProcessV1
	gpuInstance, computeInstance uint32
}

type nvml struct {
	library                             uintptr
	shutdown                            func() uint32
	deviceCount                         func(*uint32) uint32
	deviceHandle                        func(uint32, *uintptr) uint32
	deviceUUID, deviceName              func(uintptr, *byte, uint32) uint32
	deviceMemory                        func(uintptr, *nvmlMemory) uint32
	deviceUtilization                   func(uintptr, *nvmlUtilization) uint32
	deviceEncoder, deviceDecoder        func(uintptr, *uint32, *uint32) uint32
	computeProcesses, graphicsProcesses func(uintptr) ([]gpuMemory, uint32)
	processActivity                     func(uintptr, *nvmlActivity, *uint32, uint64) uint32
}

func registerNVML[T any](library uintptr, target *T, names ...string) bool {
	for _, name := range names {
		if address, err := purego.Dlsym(library, name); err == nil {
			purego.RegisterFunc(target, address)
			return true
		}
	}
	return false
}

func openNVML() (*nvml, error) {
	library, err := purego.Dlopen("libnvidia-ml.so.1", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil, fmt.Errorf("open NVIDIA NVML: %w", err)
	}
	n := &nvml{library: library}
	var init func() uint32
	if !registerNVML(library, &init, "nvmlInit_v2", "nvmlInit") ||
		!registerNVML(library, &n.shutdown, "nvmlShutdown") ||
		!registerNVML(library, &n.deviceCount, "nvmlDeviceGetCount_v2", "nvmlDeviceGetCount") ||
		!registerNVML(library, &n.deviceHandle, "nvmlDeviceGetHandleByIndex_v2", "nvmlDeviceGetHandleByIndex") ||
		!registerNVML(library, &n.deviceUUID, "nvmlDeviceGetUUID") {
		_ = purego.Dlclose(library)
		return nil, errors.New("NVIDIA NVML library is missing required device functions")
	}
	if status := init(); status != nvmlSuccess {
		_ = purego.Dlclose(library)
		return nil, fmt.Errorf("initialize NVIDIA NVML: status %d", status)
	}
	registerNVML(library, &n.deviceName, "nvmlDeviceGetName")
	registerNVML(library, &n.deviceMemory, "nvmlDeviceGetMemoryInfo")
	registerNVML(library, &n.deviceUtilization, "nvmlDeviceGetUtilizationRates")
	registerNVML(library, &n.deviceEncoder, "nvmlDeviceGetEncoderUtilization")
	registerNVML(library, &n.deviceDecoder, "nvmlDeviceGetDecoderUtilization")
	registerNVML(library, &n.processActivity, "nvmlDeviceGetProcessUtilization")
	n.computeProcesses = registerNVMLProcesses(library, "nvmlDeviceGetComputeRunningProcesses")
	n.graphicsProcesses = registerNVMLProcesses(library, "nvmlDeviceGetGraphicsRunningProcesses")
	return n, nil
}

func (n *nvml) close() {
	n.shutdown()
	_ = purego.Dlclose(n.library)
}

func registerNVMLProcesses(library uintptr, name string) func(uintptr) ([]gpuMemory, uint32) {
	var modern func(uintptr, *uint32, *nvmlProcessV2) uint32
	if registerNVML(library, &modern, name+"_v3", name+"_v2") {
		return func(device uintptr) ([]gpuMemory, uint32) {
			items, status := readNVMLList(func(count *uint32, item *nvmlProcessV2) uint32 {
				return modern(device, count, item)
			})
			rows := make([]gpuMemory, 0, len(items))
			for _, item := range items {
				if item.pid > 0 && item.pid <= math.MaxInt32 {
					rows = append(rows, gpuMemory{pid: int(item.pid), used: nvmlBytes(item.used)})
				}
			}
			return rows, status
		}
	}
	var legacy func(uintptr, *uint32, *nvmlProcessV1) uint32
	if registerNVML(library, &legacy, name) {
		return func(device uintptr) ([]gpuMemory, uint32) {
			items, status := readNVMLList(func(count *uint32, item *nvmlProcessV1) uint32 {
				return legacy(device, count, item)
			})
			rows := make([]gpuMemory, 0, len(items))
			for _, item := range items {
				if item.pid > 0 && item.pid <= math.MaxInt32 {
					rows = append(rows, gpuMemory{pid: int(item.pid), used: nvmlBytes(item.used)})
				}
			}
			return rows, status
		}
	}
	return func(uintptr) ([]gpuMemory, uint32) { return nil, nvmlNotSupported }
}

func readNVMLList[T any](query func(*uint32, *T) uint32) ([]T, uint32) {
	var count uint32
	status := query(&count, nil)
	if status != nvmlInsufficientSize && status != nvmlSuccess {
		return nil, status
	}
	// The process list can grow between the count query and the read. Allow
	// one sizing retry using the new count reported by NVML.
	for attempt := 0; attempt < 2 && count > 0 && count < 1<<22; attempt++ {
		rows := make([]T, count)
		status = query(&count, &rows[0])
		if status == nvmlSuccess && count <= uint32(len(rows)) {
			return rows[:count], status
		}
		if status != nvmlInsufficientSize {
			break
		}
	}
	return nil, status
}

func nvmlBytes(value uint64) *uint64 {
	// NVML_VALUE_NOT_AVAILABLE is all bits set. Other supported values
	// fit the signed BIGINT used for byte counts by the Panel.
	if value <= math.MaxInt64 {
		return &value
	}
	return nil
}

func nvmlString(query func(uintptr, *byte, uint32) uint32, device uintptr) string {
	if query == nil {
		return ""
	}
	var buf [256]byte
	if query(device, &buf[0], uint32(len(buf))) == nvmlSuccess {
		value, _, _ := bytes.Cut(buf[:], []byte{0})
		return validText(string(value))
	}
	return ""
}

func nvmlPercent(query func(uintptr, *uint32, *uint32) uint32, device uintptr) *uint32 {
	var value, period uint32
	if query != nil && query(device, &value, &period) == nvmlSuccess {
		return optionalPercent(value)
	}
	return nil
}

// RunGPU reads physical devices directly through the installed NVIDIA driver.
// A frame represents at most one configured interval before its actual sample time.
func RunGPU(ctx context.Context, cfg GPUConfig, emit func([]GPUFrame)) error {
	if cfg.Interval <= 0 {
		return errors.New("GPU sampling interval must be positive")
	}
	n, err := openNVML()
	if err != nil {
		return err
	}
	defer n.close()
	clock, err := readProcClock("/proc")
	if err != nil {
		return fmt.Errorf("initialize Linux GPU process metadata: %w", err)
	}
	previous := time.Now()
	ticker := time.NewTicker(cfg.Interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			now := time.Now()
			seconds := min(now.Sub(previous), cfg.Interval).Seconds()
			frames, err := n.sample(clock, now.UTC(), seconds)
			if err != nil {
				return err
			}
			if len(frames) > 0 {
				emit(frames)
			}
			previous = now
		}
	}
}

func (n *nvml) sample(clock procClock, at time.Time, seconds float64) ([]GPUFrame, error) {
	var count uint32
	if status := n.deviceCount(&count); status != nvmlSuccess {
		return nil, fmt.Errorf("enumerate NVIDIA devices: NVML status %d", status)
	}
	frames := make([]GPUFrame, 0, count)
	identities := make(map[int]ProcessIdentity)
	for index := uint32(0); index < count; index++ {
		var device uintptr
		if n.deviceHandle(index, &device) != nvmlSuccess {
			continue
		}
		uuid := nvmlString(n.deviceUUID, device)
		if uuid == "" {
			continue
		}
		frame := GPUFrame{Timestamp: at, ObservedSeconds: seconds, UUID: uuid, Index: int(index), Name: nvmlString(n.deviceName, device)}
		var memory nvmlMemory
		if n.deviceMemory != nil && n.deviceMemory(device, &memory) == nvmlSuccess {
			frame.MemoryTotal, frame.MemoryUsed = nvmlBytes(memory.total), nvmlBytes(memory.used)
		}
		var usage nvmlUtilization
		if n.deviceUtilization != nil && n.deviceUtilization(device, &usage) == nvmlSuccess {
			frame.GPUUtilization, frame.MemoryUtilization = optionalPercent(usage.gpu), optionalPercent(usage.memory)
		}
		frame.EncoderUtilization, frame.DecoderUtilization = nvmlPercent(n.deviceEncoder, device), nvmlPercent(n.deviceDecoder, device)

		compute, computeStatus := n.computeProcesses(device)
		graphics, graphicsStatus := n.graphicsProcesses(device)
		memoryByPID := gpuProcessMemory(compute, graphics)
		if (computeStatus == nvmlSuccess && (graphicsStatus == nvmlSuccess || graphicsStatus == nvmlNotSupported)) ||
			(graphicsStatus == nvmlSuccess && computeStatus == nvmlNotSupported) {
			processCount := len(memoryByPID)
			frame.ProcessCount = &processCount
		}

		activity, activityKnown := n.readActivity(device, gpuActivityCutoff(at))
		for pid, used := range memoryByPID {
			id, found := identities[pid]
			if !found {
				dir := clock.processDir(pid)
				stat, err := readProcStat(dir)
				if err != nil {
					continue
				}
				id, found = clock.identity(pid, dir, stat)
				if !found {
					continue
				}
				if fresh, err := readProcStat(dir); err != nil || fresh.start != stat.start {
					continue
				}
				identities[pid] = id
			}
			process := GPUProcess{ProcessIdentity: id, MemoryUsed: used}
			if activityKnown {
				// The NVML API reports only processes which had nonzero
				// activity, so an absent PID is idle on a supported query.
				usage := activity[pid]
				if usage.timestamp == 0 || int64(usage.timestamp) >= id.ProcessStartTime.UnixMicro() {
					process.SMUtilization, process.MemoryUtilization = optionalPercent(usage.sm), optionalPercent(usage.memory)
					process.EncoderUtilization, process.DecoderUtilization = optionalPercent(usage.encoder), optionalPercent(usage.decoder)
				}
			}
			frame.Processes = append(frame.Processes, process)
		}
		frames = append(frames, frame)
	}
	return frames, nil
}

func (n *nvml) readActivity(device uintptr, cutoff uint64) (map[int]nvmlActivity, bool) {
	if n.processActivity == nil {
		return nil, false
	}
	items, status := readNVMLList(func(count *uint32, item *nvmlActivity) uint32 {
		return n.processActivity(device, item, count, cutoff)
	})
	if status != nvmlSuccess && status != nvmlNotFound {
		return nil, false
	}
	return latestGPUActivity(items, cutoff), true
}
