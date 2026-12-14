// Package hardware collects CPU, memory, and NVIDIA GPU observations on Linux.
package hardware

import "time"

// ProcessIdentity identifies a process instance and the program it is running.
type ProcessIdentity struct {
	UID              uint32
	PID              int
	ProcessStartTime time.Time
	Name             string
	Exe              string
	Cmdline          string
}

type GPUConfig struct {
	Interval time.Duration
}

type GPUFrame struct {
	Timestamp                              time.Time
	ObservedSeconds                        float64
	UUID, Name                             string
	Index                                  int
	MemoryTotal, MemoryUsed                *uint64
	GPUUtilization, MemoryUtilization      *uint32
	EncoderUtilization, DecoderUtilization *uint32
	ProcessCount                           *int
	Processes                              []GPUProcess
}

type GPUProcess struct {
	ProcessIdentity
	MemoryUsed                             *uint64
	SMUtilization, MemoryUtilization       *uint32
	EncoderUtilization, DecoderUtilization *uint32
}

type CPUConfig struct {
	Interval, Window, PSSInterval time.Duration
}

type CPUHost struct {
	Timestamp, WindowEnd                                                  time.Time
	ObservedSeconds, MemoryObservedSeconds                                float64
	CPUCount                                                              int
	CPUUser, CPUSystem, CPUNice, CPUIdle                                  uint64
	CPUIOWait, CPUIRQ, CPUSoftIRQ, CPUSteal                               uint64
	MemorySampleTime                                                      *time.Time
	MemoryTotal, MemoryAvailable, MemoryFree, MemoryCached, MemoryBuffers *uint64
	SwapTotal, SwapFree                                                   *uint64
}

type CPUProcess struct {
	ProcessIdentity
	Timestamp                              time.Time
	ObservedSeconds, MemoryObservedSeconds float64
	CPUUser, CPUSystem                     uint64
	ThreadCountMax                         uint32
	MemorySampleTime                       *time.Time
	MemoryPSS, SwapPSS                     *uint64
}
