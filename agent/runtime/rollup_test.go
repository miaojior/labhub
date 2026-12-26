package runtime

import (
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"icps-labhub/agent/hardware"
	"icps-labhub/protocol"
)

func TestFiveMinuteProcessesKeepMinuteUserPeaks(t *testing.T) {
	start := time.Date(2026, 12, 1, 23, 55, 0, 0, time.UTC)
	windows := make(cpuWindows)
	var details []hardware.CPUProcess
	for i := 0; i < 5; i++ {
		at := start.Add(time.Duration(i) * time.Minute)
		r := hardware.CPUProcess{ProcessIdentity: hardware.ProcessIdentity{UID: 1001, PID: 42, ProcessStartTime: start}, Timestamp: at,
			CPUUser: 4, CPUSystem: 1, ObservedSeconds: 60, ThreadCountMax: uint32(i + 1), MemorySampleTime: &at,
			MemoryObservedSeconds: 60, MemoryPSS: proto.Uint64(uint64(i) * 10)}
		rows := []hardware.CPUProcess{r}
		if i == 1 {
			short := r
			short.PID = 43
			short.MemoryPSS = proto.Uint64(80)
			rows = append(rows, short)
		}
		users, closed := windows.collect([]hardware.CPUHost{{WindowEnd: at.Add(time.Minute)}}, rows)
		if len(users) != 1 || users[0].TimeNs != at.UnixNano() {
			t.Fatalf("minute %d: %v", i, users)
		}
		if i == 1 && (users[0].GetCpuUser() != 8 || users[0].Memory.GetPss() != 90) {
			t.Fatal(users[0])
		}
		if i < 4 && len(closed) != 0 {
			t.Fatal("open details sent prematurely")
		}
		details = append(details, closed...)
	}
	if len(details) != 2 || len(windows) != 0 {
		t.Fatal(details)
	}
	for _, r := range details {
		if r.Timestamp != start || r.SwapPSS != nil {
			t.Fatal(r)
		}
		if r.PID == 42 && (r.ObservedSeconds != 300 || r.CPUUser != 20 || r.ThreadCountMax != 5 || *r.MemoryPSS != 20) {
			t.Fatal(r)
		}
		if r.PID == 43 && (r.ObservedSeconds != 60 || *r.MemoryPSS != 80) {
			t.Fatal(r)
		}
	}
}

func TestGPUMinuteSharesAndLastFrame(t *testing.T) {
	start := time.Date(2026, 12, 1, 23, 59, 0, 0, time.UTC)
	windows := make(gpuWindows)
	a := hardware.GPUProcess{ProcessIdentity: hardware.ProcessIdentity{UID: 1001, PID: 10}, MemoryUsed: proto.Uint64(90), SMUtilization: proto.Uint32(0), MemoryUtilization: proto.Uint32(0)}
	b := hardware.GPUProcess{ProcessIdentity: hardware.ProcessIdentity{UID: 1002, PID: 11}, MemoryUsed: proto.Uint64(10), MemoryUtilization: proto.Uint32(0)}
	feed := func(offset, seconds int, used *uint64, processes ...hardware.GPUProcess) {
		n := len(processes)
		windows.add(hardware.GPUFrame{Timestamp: start.Add(time.Duration(offset) * time.Second), UUID: "one", ObservedSeconds: float64(seconds), MemoryUsed: used, ProcessCount: &n, Processes: processes})
	}
	feed(2, 2, proto.Uint64(100), a, b)
	feed(5, 3, proto.Uint64(50))
	b.MemoryUsed = proto.Uint64(20)
	feed(6, 1, nil, b)
	feed(61, 1, nil)
	frames := windows.finish(start.Add(time.Minute))
	if len(frames) != 1 || len(windows) != 1 {
		t.Fatal(frames)
	}
	f := frames[0]
	m := f.Minute
	if f.GetMemoryUsed() != 70 || m.GetMemoryMax() != 100 || m.GetLastMemoryUsed() != 50 || m.OccupiedSeconds != 3 || m.IdleSeconds != 3 || f.GetProcessCount() != 1 || len(f.Processes) != 2 {
		t.Fatal(f)
	}
	users := map[uint32]*protocol.GPUUserMinute{}
	for _, u := range m.Users {
		users[u.Uid] = u
	}
	if users[1001].CoreObservedSeconds != 0 || users[1001].MemoryEquivalentSeconds != 1.8 || users[1001].BandwidthEquivalentSeconds != 1 || users[1002].CoreEquivalentSeconds != 1 {
		t.Fatal(users)
	}
	for _, p := range f.Processes {
		if (p.Process.Uid == 1002) != p.PresentAtEnd || (p.PresentAtEnd && p.GetLastMemoryUsed() != 20) {
			t.Fatal(p)
		}
	}
}
