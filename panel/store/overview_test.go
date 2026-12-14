package store

import (
	"encoding/json"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"google.golang.org/protobuf/proto"

	"icps-labhub/protocol"
)

func TestPostgresOverviewTransactionSettings(t *testing.T) {
	ctx, db := postgresTestStore(t)
	// Expose the query's database settings through its normal result, on the pool's only idle connection.
	if _, err := db.pool.Exec(ctx, `SET jit = on;
		CREATE TEMP VIEW servers AS
		SELECT pg_backend_pid()::bigint AS id, now() AS last_seen,
		       current_setting('jit') || '/' || current_setting('transaction_read_only') AS display_name`); err != nil {
		t.Fatal(err)
	}
	overview, err := db.Overview(ctx, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Rows) != 1 {
		t.Fatalf("overview returned %d rows, want 1", len(overview.Rows))
	}
	var row struct {
		ServerID    string `json:"server_id"`
		DisplayName string `json:"display_name"`
	}
	if err := json.Unmarshal(overview.Rows[0], &row); err != nil {
		t.Fatal(err)
	}
	if row.DisplayName != "off/on" {
		t.Errorf("overview jit/transaction_read_only = %q, want off/on", row.DisplayName)
	}
	var backendPID, jit, readOnly string
	if err := db.pool.QueryRow(ctx, `SELECT pg_backend_pid()::text, current_setting('jit'),
		current_setting('transaction_read_only')`).Scan(&backendPID, &jit, &readOnly); err != nil {
		t.Fatal(err)
	}
	if backendPID != row.ServerID || jit != "on" || readOnly != "off" {
		t.Fatalf("next query on the same connection must restore jit and read/write mode, got pid=%s jit=%s read_only=%s",
			backendPID, jit, readOnly)
	}
}

func TestPostgresOverview(t *testing.T) {
	ctx, db := postgresTestStore(t)
	minute := time.Date(2026, 12, 2, 8, 0, 0, 0, db.location)
	end := minute.Add(time.Minute)
	now := end.Add(15 * time.Second)
	active := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "two GPUs"}
	inactive := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "offline"}
	register := func(identity *protocol.Identity, at time.Time) string {
		t.Helper()
		id, err := db.Register(ctx, identity, at)
		if err != nil {
			t.Fatal(err)
		}
		return strconv.FormatInt(id, 10)
	}
	activeID := register(active, now)
	inactiveID := register(inactive, now.Add(-5*time.Minute))
	mount := func(path string, at time.Time) *protocol.FilesystemMount {
		return &protocol.FilesystemMount{Mountpoint: path, Source: "/dev/sda", FilesystemType: "ext4", TimeNs: at.UnixNano(),
			TotalBytes: proto.Uint64(9007199254740993), UsedBytes: proto.Uint64(0), AvailableBytes: proto.Uint64(9007199254740992)}
	}
	frame := func(card string, idx int32, at time.Time, seconds float64, core, bandwidth *uint32, used *uint64) *protocol.GPUFrame {
		return &protocol.GPUFrame{Uuid: card, Name: card, Index: idx, TimeNs: at.UnixNano(), ObservedSeconds: seconds,
			MemoryTotal: proto.Uint64(100), MemoryUsed: used, GpuUtilization: core, MemoryUtilization: bandwidth}
	}
	gpuProcess := func(uid uint32, pid int32, used *uint64) *protocol.GPUProcess {
		return &protocol.GPUProcess{Process: &protocol.Process{Uid: uid, Pid: pid}, MemoryUsed: used}
	}
	batch := &protocol.Batch{Identity: active, SentAtNs: now.UnixNano(),
		Accounts: []*protocol.Account{{Uid: 1001, Name: "alice"}, {Uid: 1002, Name: "former"}},
		CpuHosts: []*protocol.CPUHost{
			// An older Agent reports its default minute without a window end.
			{TimeNs: minute.UnixNano(), ObservedSeconds: 60, Cpu: &protocol.CPUTicks{User: 30, Idle: 60, Iowait: 10}},
			{TimeNs: end.UnixNano(), WindowEndNs: end.Add(time.Minute).UnixNano(), ObservedSeconds: 60, Cpu: &protocol.CPUTicks{User: 100},
				Memory: &protocol.HostMemory{TimeNs: now.UnixNano(), ObservedSeconds: 60, Total: proto.Uint64(100), Available: proto.Uint64(75)}},
		},
		Gpu: []*protocol.GPUFrame{
			frame("first", 0, minute.Add(time.Second), 2, proto.Uint32(0), nil, proto.Uint64(50)),
			frame("first", 0, minute.Add(4*time.Second), 3, proto.Uint32(40), proto.Uint32(10), proto.Uint64(0)),
			frame("first", 0, end, 1, nil, proto.Uint32(50), nil),
			frame("first", 0, end.Add(time.Second), 1, proto.Uint32(100), proto.Uint32(100), proto.Uint64(100)),
			frame("second", 1, minute.Add(10*time.Second), 1, proto.Uint32(7), proto.Uint32(8), proto.Uint64(20)),
		},
		Filesystems: &protocol.FilesystemSnapshot{TimeNs: end.UnixNano(), Mounts: []*protocol.FilesystemMount{
			mount("/", end), {Mountpoint: "/mnt/data", FilesystemType: "nfs4", TimeNs: end.UnixNano()},
		}},
	}
	batch.Gpu[0].ProcessCount = proto.Int32(1)
	batch.Gpu[0].Processes = []*protocol.GPUProcess{gpuProcess(1002, 20, proto.Uint64(50))}
	batch.Gpu[2].ProcessCount = proto.Int32(4)
	batch.Gpu[2].Processes = []*protocol.GPUProcess{
		gpuProcess(1001, 10, proto.Uint64(10)),
		gpuProcess(1001, 11, proto.Uint64(20)),
		gpuProcess(1003, 30, nil),
	}
	batch.Gpu[4].ProcessCount = proto.Int32(0)
	report := func(batch *protocol.Batch) {
		t.Helper()
		if err := db.Report(ctx, batch, now); err != nil {
			t.Fatal(err)
		}
	}
	report(batch)
	report(&protocol.Batch{Identity: active, SentAtNs: now.UnixNano()})
	report(&protocol.Batch{Identity: active, SentAtNs: now.UnixNano(),
		Filesystems: &protocol.FilesystemSnapshot{TimeNs: minute.UnixNano(), Mounts: []*protocol.FilesystemMount{mount("/old", minute)}}})

	type row struct {
		ServerID    string            `json:"server_id"`
		Online      bool              `json:"online"`
		CPU         map[string]any    `json:"cpu"`
		Memory      map[string]any    `json:"memory"`
		Filesystems []filesystemMount `json:"filesystems"`
		GPUs        []map[string]any  `json:"gpus"`
	}
	requireField := func(m map[string]any, key string, want any) {
		t.Helper()
		got, found := m[key]
		if !found || got != want {
			t.Fatalf("field %s is %v, want %v in %v", key, got, want, m)
		}
	}
	read := func() []row {
		t.Helper()
		overview, err := db.Overview(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		if len(overview.Rows) != 2 || overview.NextOffset != nil {
			t.Fatalf("unexpected overview: %+v", overview)
		}
		rows := make([]row, 2)
		for i, raw := range overview.Rows {
			if err := json.Unmarshal(raw, &rows[i]); err != nil {
				t.Fatal(err)
			}
		}
		return rows
	}
	rows := read()
	first, second := rows[0], rows[1]
	if first.ServerID != activeID || !first.Online || second.ServerID != inactiveID || second.Online ||
		second.CPU != nil || second.Memory != nil || second.GPUs == nil || len(second.GPUs) != 0 ||
		second.Filesystems == nil || len(second.Filesystems) != 0 {
		t.Fatalf("unexpected states: %+v", rows)
	}
	requireField(first.CPU, "utilization_percent", float64(30))
	requireField(first.CPU, "observed_seconds", float64(60))
	requireField(first.Memory, "used_bytes", "25")
	if len(first.GPUs) != 2 {
		t.Fatalf("expected two GPUs, got %+v", first.GPUs)
	}
	requireField(first.GPUs[0], "index", float64(0))
	requireField(first.GPUs[0], "gpu_core_utilization_percent", float64(30))
	requireField(first.GPUs[0], "gpu_bandwidth_utilization_percent", float64(20))
	requireField(first.GPUs[0], "memory_used_bytes", "0")
	requireField(first.GPUs[0], "observed_seconds", float64(5))
	requireField(first.GPUs[1], "gpu_core_utilization_percent", float64(7))
	wantOccupants := map[string]any{
		"complete": false,
		"users": []any{
			map[string]any{"uid": float64(1001), "username": "alice", "memory_used_bytes": "30"},
			map[string]any{"uid": float64(1003), "username": nil, "memory_used_bytes": nil},
		},
	}
	if got := first.GPUs[0]["occupants"]; !reflect.DeepEqual(got, wantOccupants) {
		t.Fatalf("GPU 0 occupants = %v, want %v", got, wantOccupants)
	}
	wantIdle := map[string]any{"complete": true, "users": []any{}}
	if got := first.GPUs[1]["occupants"]; !reflect.DeepEqual(got, wantIdle) {
		t.Fatalf("GPU 1 occupants = %v, want %v", got, wantIdle)
	}
	if len(first.Filesystems) != 2 || first.Filesystems[0].TotalBytes == nil || *first.Filesystems[0].TotalBytes != "9007199254740993" ||
		first.Filesystems[1].TotalBytes != nil || first.Filesystems[1].UsedPercent != nil {
		t.Fatalf("unexpected filesystems: %+v", first.Filesystems)
	}

	// A failed ingestion must leave both raw telemetry and the current snapshot intact.
	invalid := &protocol.Batch{Identity: active, SentAtNs: now.UnixNano(),
		Gpu:         []*protocol.GPUFrame{frame("third", 2, end, 1, proto.Uint32(100), nil, nil)},
		Filesystems: &protocol.FilesystemSnapshot{TimeNs: now.UnixNano(), Mounts: []*protocol.FilesystemMount{mount("/", now), mount("/", now)}}}
	if err := db.Report(ctx, invalid, now); err == nil {
		t.Fatal("duplicate mount should reject the batch")
	}
	if rows := read(); len(rows[0].GPUs) != 2 || len(rows[0].Filesystems) != 2 {
		t.Fatalf("invalid batch changed overview: %+v", rows[0])
	}
	report(&protocol.Batch{Identity: active, SentAtNs: now.UnixNano(),
		Filesystems: &protocol.FilesystemSnapshot{TimeNs: now.UnixNano()}})
	if rows := read(); rows[0].Filesystems == nil || len(rows[0].Filesystems) != 0 {
		t.Fatalf("empty successful snapshot should remove unmounted filesystems: %+v", rows[0].Filesystems)
	}
	now = now.Add(time.Minute)
	rows = read()
	requireField(rows[0].GPUs[0], "occupants", nil) // Latest frame did not report its processes.
	requireField(rows[0].GPUs[1], "occupants", nil) // An older idle frame cannot confirm current occupancy.
}
