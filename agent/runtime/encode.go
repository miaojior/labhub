package runtime

import (
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"icps-labhub/agent/disk"
	"icps-labhub/agent/filesystem"
	"icps-labhub/agent/hardware"
	"icps-labhub/agent/network"
	"icps-labhub/protocol"
)

func text(value string) string {
	// Linux strings can contain arbitrary bytes. Preserve the complete byte sequence
	// as a quoted escaped string when the value cannot be represented in PostgreSQL TEXT.
	if !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return strconv.QuoteToASCII(value)
	}
	return value
}

func program(name, exe, cmdline string) *protocol.Program {
	if name == "" && exe == "" && cmdline == "" {
		return nil
	}
	return &protocol.Program{Name: text(name), Exe: text(exe), Cmdline: text(cmdline)}
}

func inNanos(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixNano()
}

func process(p hardware.ProcessIdentity) *protocol.Process {
	return &protocol.Process{Uid: p.UID, Pid: int32(p.PID), StartNs: inNanos(p.ProcessStartTime), Program: program(p.Name, p.Exe, p.Cmdline)}
}

func encodeNetwork(s network.Sample) *protocol.NetworkSample {
	return &protocol.NetworkSample{
		TimeNs: inNanos(s.Timestamp), Uid: s.UID, Pid: int32(s.PID), Ppid: int32(s.PPID), Gppid: int32(s.GPPID),
		Program: program(s.Name, s.Exe, s.Cmdline), Parent: program(s.PName, s.PExe, s.PCmdline), Grandparent: program(s.GPName, s.GPExe, s.GPCmdline),
		Family: uint32(s.Family), IpProtocol: uint32(s.Protocol), Laddr: s.LAddr, Raddr: s.RAddr, Lport: uint32(s.LPort), Rport: uint32(s.RPort),
		Netns: s.NetNS, Domain: text(s.Domain), SendBytes: s.SendBytes, RecvBytes: s.RecvBytes, SendOps: s.SendOps, RecvOps: s.RecvOps,
	}
}

func encodeGPU(f hardware.GPUFrame) *protocol.GPUFrame {
	item := &protocol.GPUFrame{TimeNs: inNanos(f.Timestamp), ObservedSeconds: f.ObservedSeconds, Uuid: f.UUID, Name: text(f.Name),
		Index: int32(f.Index), MemoryTotal: f.MemoryTotal, MemoryUsed: f.MemoryUsed, GpuUtilization: f.GPUUtilization,
		MemoryUtilization: f.MemoryUtilization, EncoderUtilization: f.EncoderUtilization, DecoderUtilization: f.DecoderUtilization}
	if f.ProcessCount != nil {
		count := int32(*f.ProcessCount)
		item.ProcessCount = &count
	}
	for _, p := range f.Processes {
		item.Processes = append(item.Processes, &protocol.GPUProcess{Process: process(p.ProcessIdentity), MemoryUsed: p.MemoryUsed,
			SmUtilization: p.SMUtilization, MemoryUtilization: p.MemoryUtilization,
			EncoderUtilization: p.EncoderUtilization, DecoderUtilization: p.DecoderUtilization})
	}
	return item
}

func encodeCPUHost(s hardware.CPUHost) *protocol.CPUHost {
	item := &protocol.CPUHost{TimeNs: inNanos(s.Timestamp), ObservedSeconds: s.ObservedSeconds, CpuCount: int32(s.CPUCount)}
	if s.ObservedSeconds > 0 {
		item.WindowEndNs = inNanos(s.WindowEnd)
		item.Cpu = &protocol.CPUTicks{User: s.CPUUser, System: s.CPUSystem, Nice: s.CPUNice, Idle: s.CPUIdle,
			Iowait: s.CPUIOWait, Irq: s.CPUIRQ, Softirq: s.CPUSoftIRQ, Steal: s.CPUSteal}
	}
	if s.MemorySampleTime != nil && s.MemoryObservedSeconds > 0 {
		item.Memory = &protocol.HostMemory{TimeNs: inNanos(*s.MemorySampleTime), ObservedSeconds: s.MemoryObservedSeconds,
			Total: s.MemoryTotal, Available: s.MemoryAvailable, Free: s.MemoryFree, Cached: s.MemoryCached, Buffers: s.MemoryBuffers,
			SwapTotal: s.SwapTotal, SwapFree: s.SwapFree}
	}
	return item
}

func encodeCPUProcess(s hardware.CPUProcess) *protocol.CPUProcess {
	item := &protocol.CPUProcess{TimeNs: inNanos(s.Timestamp), Process: process(s.ProcessIdentity), ObservedSeconds: s.ObservedSeconds,
		CpuUser: s.CPUUser, CpuSystem: s.CPUSystem, ThreadCountMax: s.ThreadCountMax}
	if s.MemorySampleTime != nil && s.MemoryObservedSeconds > 0 {
		item.Memory = &protocol.ProcessMemory{TimeNs: inNanos(*s.MemorySampleTime), ObservedSeconds: s.MemoryObservedSeconds,
			Pss: s.MemoryPSS, SwapPss: s.SwapPSS}
	}
	return item
}

func encodeDisk(s disk.Sample) *protocol.DiskSample {
	return &protocol.DiskSample{TimeNs: inNanos(s.Timestamp), Uid: s.UID, HomePath: text(s.HomePath), UsedBytes: uint64(s.UsedBytes)}
}

func encodeFilesystems(at time.Time, samples []filesystem.Sample) *protocol.FilesystemSnapshot {
	snapshot := &protocol.FilesystemSnapshot{TimeNs: inNanos(at), Mounts: make([]*protocol.FilesystemMount, 0, len(samples))}
	for _, sample := range samples {
		mount := &protocol.FilesystemMount{Mountpoint: text(sample.Mountpoint), Source: text(sample.Source),
			FilesystemType: text(sample.Type), TimeNs: inNanos(sample.SampledAt)}
		if c := sample.Capacity; c != nil {
			mount.TotalBytes, mount.UsedBytes, mount.AvailableBytes = &c.Total, &c.Used, &c.Available
		}
		snapshot.Mounts = append(snapshot.Mounts, mount)
	}
	return snapshot
}
