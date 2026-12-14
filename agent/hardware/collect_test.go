package hardware

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCPUWindowUsesCounterDeltasAndKeepsDepartedProcess(t *testing.T) {
	root := t.TempDir()
	writeProcFile(t, root, "self/auxv", string(binary.NativeEndian.AppendUint64(binary.NativeEndian.AppendUint64(nil, 17), 250)))
	writeProcFile(t, root, "stat", "cpu  100 5 10 900 2 3 4 5 9 3\ncpu0 100 5 10 900 2 3 4 5 9 3\nbtime 1700000000\n")
	writeProcFile(t, root, "42/stat", "42 (worker ) test) S 1 0 0 0 0 0 0 0 0 0 90 25 0 0 0 0 2 0 125 0 0\n")
	writeProcFile(t, root, "42/status", "Uid:\t1234\t5678\t5678\t5678\n")
	writeProcFile(t, root, "42/cmdline", "worker\x00alpha beta\x00--verbose\x00")
	clock, err := readProcClock(root)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 2, 0, 3, 0, 0, time.UTC)
	window := cpuWindow{host: CPUHost{Timestamp: start}, processes: make(map[ProcessIdentity]CPUProcess)}
	first, err := clock.readCPU(start)
	if err != nil {
		t.Fatal(err)
	}
	window.add(clock, cpuSnapshot{}, first)
	if window.host.CPUUser != 0 || window.host.ObservedSeconds != 0 {
		t.Fatalf("initial cumulative counters were counted: %#v", window.host)
	}
	writeProcFile(t, root, "stat", "cpu  150 6 23 1100 1 3 5 5 32 3\ncpu0 150 6 23 1100 1 3 5 5 32 3\nbtime 1700000000\n")
	writeProcFile(t, root, "42/stat", "42 (worker ) test) S 1 0 0 0 0 0 0 0 0 0 110 29 0 0 0 0 3 0 125 0 0\n")
	second, err := clock.readCPU(start.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	window.add(clock, first, second)
	if err := os.RemoveAll(filepath.Join(root, "42")); err != nil {
		t.Fatal(err)
	}
	writeProcFile(t, root, "meminfo", "MemTotal:  4096 kB\nMemAvailable: 1024 kB\nMemFree: 500 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n")
	memoryTime := start.Add(2*time.Second + 5*time.Millisecond)
	memory := clock.readMemory(t.Context(), memoryTime, 58)
	window.mergeMemory(memory)
	if window.host.ObservedSeconds != 1 || window.host.CPUUser != 200_000_000 || window.host.CPUSystem != 52_000_000 || window.host.CPUIOWait != 0 || window.host.CPUCount != 1 {
		t.Fatalf("unexpected host deltas: %#v", window.host)
	}
	if window.host.MemoryObservedSeconds != 58 || *window.host.MemorySampleTime != memoryTime || *window.host.MemoryAvailable != 1_048_576 || window.host.MemoryCached != nil {
		t.Fatalf("unexpected host memory: %#v", window.host)
	}
	if len(window.processes) != 1 {
		t.Fatalf("got %d process instances", len(window.processes))
	}
	for id, row := range window.processes {
		if id.UID != 1234 || id.PID != 42 || id.Name != "worker ) test" || id.Cmdline != "worker alpha beta --verbose" || !id.ProcessStartTime.Equal(time.Unix(1700000000, 500_000_000)) {
			t.Fatalf("unexpected process identity: %#v", id)
		}
		if row.CPUUser != 80_000_000 || row.CPUSystem != 16_000_000 || row.ThreadCountMax != 3 || row.ObservedSeconds != 1 || row.MemoryPSS != nil {
			t.Fatalf("unexpected process CPU or memory: %#v", row)
		}
	}
}

func TestMemoryRollupPreservesZeroAndMissingPSS(t *testing.T) {
	root := t.TempDir()
	clock := procClock{root: root, tickRate: 100, boot: time.Unix(1700000000, 0)}
	writeProcFile(t, root, "123/stat", "123 (job) S 1 0 0 0 0 0 0 0 0 0 90 25 0 0 0 0 2 0 200 0 0\n")
	writeProcFile(t, root, "123/status", "Uid: 1000 1000 1000 1000\n")
	writeProcFile(t, root, "123/smaps_rollup", "Rss: 125 kB\nPss: 0 kB\nPss_Anon: 1 kB\nSwapPss: 42 kB\n")
	now := time.Date(2026, 12, 2, 0, 3, 0, 3_000_000, time.UTC)
	memory := clock.readMemory(t.Context(), now, 60)
	if len(memory.processes) != 1 || memory.host.MemorySampleTime != nil {
		t.Fatalf("unexpected memory scan: %#v", memory)
	}
	row := memory.processes[0]
	if row.MemoryPSS == nil || *row.MemoryPSS != 0 || row.SwapPSS == nil || *row.SwapPSS != 43_008 || row.MemoryObservedSeconds != 60 || *row.MemorySampleTime != now {
		t.Fatalf("unexpected PSS sample: %#v", row)
	}
	writeProcFile(t, root, "123/smaps_rollup", "Rss: 125 kB\nPss_Anon: 1 kB\n")
	if rows := clock.readMemory(t.Context(), now, 60).processes; len(rows) != 0 {
		t.Fatalf("unexpected memory rows without PSS: %#v", rows)
	}
}

func TestMemoryRoundArrivingBeforeItsCPUWindowStaysWithThatWindow(t *testing.T) {
	start := time.Date(2026, 12, 2, 0, 3, 0, 0, time.UTC)
	current := newCPUWindow(start)
	next := start.Add(time.Minute)
	observed := next.Add(3 * time.Millisecond)
	mem := memoryScan{
		start: next,
		host:  CPUHost{Timestamp: observed, MemorySampleTime: &observed, MemoryObservedSeconds: 59.997},
	}
	pending := make(memoryWindows)
	emit := func([]CPUHost, []CPUProcess) { t.Fatal("PSS round emitted before its CPU window opened") }
	pending.submit(&current, mem, emit)
	if current.host.MemorySampleTime != nil {
		t.Fatalf("PSS round was merged into an earlier window: %#v", current.host)
	}
	current = newCPUWindow(next)
	pending.mergeInto(&current, emit)
	if current.host.MemorySampleTime == nil || !current.host.MemorySampleTime.Equal(observed) || len(pending) != 0 {
		t.Fatalf("PSS round was not merged into its CPU window: %#v", current.host)
	}
}

func TestNVMLProcessRecordsMergeByPID(t *testing.T) {
	zero := uint64(0)
	known := uint64(65536)
	compute := []gpuMemory{{pid: 1, used: nil}, {pid: 2, used: &zero}, {pid: 3, used: &known}}
	graphics := []gpuMemory{{pid: 1, used: &known}, {pid: 2, used: nil}, {pid: 3, used: &known}, {pid: 4, used: &zero}}
	got := gpuProcessMemory(compute, graphics)
	if len(got) != 4 || got[1] == nil || *got[1] != 65536 || got[2] == nil || *got[2] != 0 || *got[3] != 65536 || *got[4] != 0 {
		t.Fatalf("unexpected deduplicated device process memory: %#v", got)
	}
}

func TestNVMLActivityRetainsNewestSampleAndDistinguishesMissing(t *testing.T) {
	now := time.Unix(10, 0)
	activity := latestGPUActivity([]nvmlActivity{
		{pid: 1, timestamp: 9_500_000, sm: 0, memory: 255, encoder: 100, decoder: 2},
		{pid: 1, timestamp: 9_100_000, sm: 17, memory: 20, encoder: 12, decoder: 1},
		{pid: 2, timestamp: 9_200_000, sm: 25, memory: 50},
		{pid: 3, timestamp: 8_600_000, sm: 25, memory: 50},
	}, gpuActivityCutoff(now))
	if len(activity) != 2 || activity[1].timestamp != 9_500_000 || activity[3].timestamp != 0 {
		t.Fatalf("unexpected activity: %#v", activity)
	}
	if sm, memory := optionalPercent(activity[1].sm), optionalPercent(activity[1].memory); sm == nil || *sm != 0 || memory != nil {
		t.Fatalf("unexpected percentages: SM=%v memory=%v", sm, memory)
	}
}

func writeProcFile(t *testing.T, root, name, contents string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}
