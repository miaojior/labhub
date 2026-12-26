package store

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/google/uuid"
	"google.golang.org/protobuf/proto"

	"icps-labhub/protocol"
)

func TestPostgresCompactLegacySamples(t *testing.T) {
	ctx, db := postgresTestStore(t)
	start := time.Date(2026, 12, 2, 18, 0, 0, 0, db.location)
	now := start.Add(6 * time.Minute)
	id := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "legacy"}
	sid, err := db.Register(ctx, id, now)
	if err != nil {
		t.Fatal(err)
	}
	p := &protocol.Process{Uid: 1001, Pid: 123}
	batch := &protocol.Batch{Identity: id, SentAtNs: now.UnixNano()}
	for i := range 60 {
		ns := start.Add(time.Duration(i) * time.Second).UnixNano()
		batch.Gpu = append(batch.Gpu, &protocol.GPUFrame{TimeNs: ns, Uuid: "card", Name: "name", ObservedSeconds: 1, ProcessCount: proto.Int32(1), MemoryUsed: proto.Uint64(uint64(i)), Processes: []*protocol.GPUProcess{{Process: p, MemoryUsed: proto.Uint64(10)}}})
		if i%10 == 0 {
			batch.Network = append(batch.Network, &protocol.NetworkSample{TimeNs: ns, Uid: 1001, Family: 2, Raddr: "192.0.2.1", RecvBytes: 5, RecvOps: 1})
		}
	}
	for i := range 5 {
		ns := start.Add(time.Duration(i) * time.Minute).UnixNano()
		batch.CpuProcesses = append(batch.CpuProcesses, &protocol.CPUProcess{TimeNs: ns, Process: p, ObservedSeconds: 60, CpuUser: 5, Memory: &protocol.ProcessMemory{TimeNs: ns, ObservedSeconds: 60, Pss: proto.Uint64(uint64(i * 10))}})
	}
	if err := db.Report(ctx, batch, now); err != nil {
		t.Fatal(err)
	}
	// Restart inside the last minute of the same five-minute window.
	split := &protocol.Batch{Identity: id, SentAtNs: now.UnixNano(), ProcessWindows: true,
		CpuProcesses: []*protocol.CPUProcess{{TimeNs: start.UnixNano(), Process: p, ObservedSeconds: 10, CpuUser: 2}},
		CpuUsers:     []*protocol.CPUUserMinute{{TimeNs: start.Add(4 * time.Minute).UnixNano(), Uid: p.Uid, CpuUser: proto.Uint64(2), CpuSystem: proto.Uint64(0)}}}
	if err := db.Report(ctx, split, now); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := db.CompactDetails(ctx, sid, 1); err != nil {
			t.Fatal(err)
		}
		for table, check := range map[string]string{
			networkTable: "recv_bytes=30 AND recv_ops=6",
			deviceTable:  "last_memory_used=59 AND observed_seconds=60",
			gpuProcTable: "present_at_end AND last_memory_used=10",
			cpuProcTable: "cpu_user=27 AND memory_pss=20 AND observed_seconds=310",
		} {
			var ok bool
			if err := db.pool.QueryRow(ctx, "SELECT count(*)=1 AND bool_and(bucketed AND timestamp=$1 AND "+check+") FROM "+table, start).Scan(&ok); err != nil || !ok {
				t.Fatal(table, ok, err)
			}
		}
	}
	batch = &protocol.Batch{Identity: id, SentAtNs: now.UnixNano(), ProcessWindows: true, Network: []*protocol.NetworkSample{{TimeNs: now.UnixNano(), Family: 2, Uid: 1001, RecvBytes: 42, RecvOps: 1}}}
	if err := db.Report(ctx, batch, now); err != nil {
		t.Fatal(err)
	}
}

func TestPostgresWindowedDetails(t *testing.T) {
	ctx, db := postgresTestStore(t)
	hour := time.Date(2026, 12, 2, 18, 0, 0, 0, db.location)
	at := hour.Add(5 * time.Minute)
	last := at.Add(59 * time.Second)
	now := last.Add(10 * time.Second)
	identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "window fixture"}
	sid, err := db.Register(ctx, identity, now)
	if err != nil {
		t.Fatal(err)
	}
	p := &protocol.Process{Uid: 1001, Pid: 41}
	legacy := &protocol.Batch{Identity: identity, SentAtNs: hour.Add(time.Minute).UnixNano(),
		CpuProcesses: []*protocol.CPUProcess{{TimeNs: hour.UnixNano(), Process: p, CpuUser: 5, ObservedSeconds: 60, ThreadCountMax: 1}},
	}
	if err := db.Report(ctx, legacy, now); err != nil {
		t.Fatal(err)
	}
	batch := &protocol.Batch{Identity: identity, SentAtNs: now.UnixNano(), ProcessWindows: true,
		CpuUsers: []*protocol.CPUUserMinute{{TimeNs: at.UnixNano(), Uid: 1001, CpuUser: proto.Uint64(12), CpuSystem: proto.Uint64(0),
			Memory: &protocol.ProcessMemory{TimeNs: at.UnixNano(), ObservedSeconds: 60, Pss: proto.Uint64(95)}}},
		CpuProcesses: []*protocol.CPUProcess{{TimeNs: at.UnixNano(), Process: p, CpuUser: 12, ObservedSeconds: 60, ThreadCountMax: 1,
			Memory: &protocol.ProcessMemory{TimeNs: at.UnixNano(), ObservedSeconds: 60, Pss: proto.Uint64(55)}}},
		Gpu: []*protocol.GPUFrame{{TimeNs: at.UnixNano(), Uuid: "window", Name: "GPU", ObservedSeconds: 60, ProcessCount: proto.Int32(1),
			MemoryTotal: proto.Uint64(200), MemoryUsed: proto.Uint64(100), GpuUtilization: proto.Uint32(30),
			Minute: &protocol.GPUMinute{SampledAtNs: last.UnixNano(), MemorySampledAtNs: last.UnixNano(), LastMemoryUsed: proto.Uint64(80),
				MemoryMax: proto.Uint64(135), OccupiedSeconds: 60, Core: &protocol.WeightedMetric{Integral: 900, Seconds: 30},
				Memory: &protocol.WeightedMetric{Integral: 6000, Seconds: 60},
				Users: []*protocol.GPUUserMinute{{Uid: 1001, OccupiedSeconds: 60, MemoryEquivalentSeconds: 50, MemoryIntegral: 4800, MemoryMax: 120,
					CoreEquivalentSeconds: 20, CoreObservedSeconds: 30, BandwidthEquivalentSeconds: 51, BandwidthObservedSeconds: 60},
					{Uid: 1002, OccupiedSeconds: 10, MemoryEquivalentSeconds: 10, MemoryIntegral: 1200, MemoryMax: 120, CoreEquivalentSeconds: 10, CoreObservedSeconds: 10, BandwidthEquivalentSeconds: 9, BandwidthObservedSeconds: 10}}},
			Processes: []*protocol.GPUProcess{{Process: p, MemoryUsed: proto.Uint64(80), LastMemoryUsed: proto.Uint64(74), PresentAtEnd: true},
				{Process: &protocol.Process{Uid: 1002, Pid: 42}, MemoryUsed: proto.Uint64(120)}}}},
	}
	if err := db.Report(ctx, batch, now); err != nil {
		t.Fatal(err)
	}
	for _, end := range []time.Time{at.Add(time.Minute), hour.Add(time.Hour), hour.Add(61 * time.Minute)} {
		q := Selection{Servers: []int64{sid}, Start: hour, End: end, Limit: 20}
		read := func(kind string, n int) map[string]any {
			t.Helper()
			result, err := db.QuerySummary(ctx, kind, q, hour.Add(2*time.Hour))
			if err != nil || len(result.Rows) != n {
				t.Fatalf("%s: %v %s", kind, err, result.Rows)
			}
			var row map[string]any
			if err := json.Unmarshal(result.Rows[0], &row); err != nil {
				t.Fatal(err)
			}
			return row
		}
		if row := read("cpu_users", 1); row["user_ns"] != "17" {
			t.Fatal(row)
		}
		if row := read("memory_users", 1); row["peak_pss_bytes"] != "95" {
			t.Fatal(row)
		}
		if row := read("gpu_devices", 1); row["gpu_utilization_percent"] != 30.0 || row["peak_memory_used_bytes"] != "135" {
			t.Fatal(row)
		}
		if row := read("gpu_users", 2); row["uid"] != 1001.0 || math.Abs(row["core_card_hours"].(float64)*3600-20) > 1e-7 {
			t.Fatal(row)
		}
	}
	overview, err := db.Overview(ctx, now)
	if err != nil || len(overview.Rows) != 1 {
		t.Fatal(overview, err)
	}
	var server struct {
		GPUs []struct {
			Memory    string  `json:"memory_used_bytes"`
			Core      float64 `json:"gpu_core_utilization_percent"`
			Occupants struct {
				Complete bool
				Users    []struct {
					UID    int
					Memory string `json:"memory_used_bytes"`
				}
			}
		}
	}
	if err := json.Unmarshal(overview.Rows[0], &server); err != nil || len(server.GPUs) != 1 {
		t.Fatal(err, server)
	}
	card := server.GPUs[0]
	if card.Core != 30 || card.Memory != "80" || !card.Occupants.Complete || len(card.Occupants.Users) != 1 || card.Occupants.Users[0].Memory != "74" || card.Occupants.Users[0].UID != 1001 {
		t.Fatal(card)
	}
	for range 2 {
		if err := db.CompactDetails(ctx, sid, 1); err != nil {
			t.Fatal(err)
		}
		result, err := db.QuerySummary(ctx, "cpu_users", Selection{Servers: []int64{sid}, Start: hour, End: at.Add(time.Minute), Limit: 20}, now)
		if err != nil || len(result.Rows) != 1 {
			t.Fatal(result, err)
		}
		var cpu struct {
			User string `json:"user_ns"`
		}
		if err := json.Unmarshal(result.Rows[0], &cpu); err != nil || cpu.User != "17" {
			t.Fatal(cpu, err)
		}
	}
	if err := db.Maintain(ctx, now.AddDate(0, 0, 92)); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"gpu_device_minutes", "gpu_user_minutes", "cpu_memory_user_minutes"} {
		var count int
		if err := db.pool.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&count); err != nil || count != 0 {
			t.Fatal(table, count, err)
		}
	}
}
