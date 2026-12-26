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

func TestPostgresGPUUsersKeepValidSamplesWithGaps(t *testing.T) {
	ctx, db := postgresTestStore(t)
	hour := time.Date(2026, 12, 2, 18, 0, 0, 0, db.location)
	now := hour.Add(2 * time.Hour)
	identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "GPU fixture"}
	server, err := db.Register(ctx, identity, now)
	if err != nil {
		t.Fatal(err)
	}
	process := func(uid uint32, core *uint32) *protocol.GPUProcess {
		return &protocol.GPUProcess{Process: &protocol.Process{Uid: uid, Pid: int32(uid)},
			MemoryUsed: proto.Uint64(100), SmUtilization: core, MemoryUtilization: proto.Uint32(0)}
	}
	frame := func(at time.Time, a, b *uint32) *protocol.GPUFrame {
		return &protocol.GPUFrame{TimeNs: at.UnixNano(), Uuid: "shared-gpu", Name: "shared GPU",
			ObservedSeconds: 1, ProcessCount: proto.Int32(2),
			Processes: []*protocol.GPUProcess{process(1001, a), process(1002, b)}}
	}
	if err := db.Report(ctx, &protocol.Batch{Identity: identity, SentAtNs: now.UnixNano(), Gpu: []*protocol.GPUFrame{
		frame(hour.Add(time.Minute), proto.Uint32(0), proto.Uint32(50)),
		frame(hour.Add(2*time.Minute), nil, proto.Uint32(0)),
	}}, now); err != nil {
		t.Fatal(err)
	}
	type user struct {
		Core      *float64 `json:"core_card_hours"`
		Bandwidth *float64 `json:"bandwidth_card_hours"`
		Combined  *float64 `json:"combined_card_hours"`
	}
	read := func(start, end time.Time) []user {
		t.Helper()
		q := Selection{Start: start, End: end, Servers: []int64{server}, Limit: 20}
		result, err := db.QuerySummary(ctx, "gpu_users", q, now)
		if err != nil || len(result.Rows) != 2 {
			t.Fatalf("unexpected GPU result: %s (%v)", result.Rows, err)
		}
		users := make([]user, 2)
		for i, row := range result.Rows {
			if err := json.Unmarshal(row, &users[i]); err != nil {
				t.Fatal(err)
			}
		}
		return users
	}
	requireSeconds := func(value *float64, seconds float64) {
		t.Helper()
		if value == nil {
			t.Fatalf("missing value, want %f card-seconds", seconds)
		}
		if math.Abs(*value*3600-seconds) > 1e-9 {
			t.Fatalf("got %f card-seconds, want %f", *value*3600, seconds)
		}
	}
	for _, end := range []time.Time{hour.Add(time.Hour), hour.Add(3 * time.Minute)} {
		users := read(hour, end)
		requireSeconds(users[0].Core, 0)
		requireSeconds(users[1].Core, 1)
		for i, u := range users {
			requireSeconds(u.Bandwidth, 1)
			requireSeconds(u.Combined, 0.7+float64(i)*0.3)
		}
	}
	for _, u := range read(hour.Add(2*time.Minute), hour.Add(3*time.Minute)) {
		if u.Core != nil || u.Combined != nil {
			t.Fatal("a window with only missing core samples must keep core and combined null")
		}
		requireSeconds(u.Bandwidth, 0.5)
	}
	if err := db.CompactDetails(ctx, server, 1); err != nil {
		t.Fatal(err)
	}
	users := read(hour, hour.Add(3*time.Minute))
	requireSeconds(users[0].Core, 0)
	requireSeconds(users[1].Core, 1)
	requireSeconds(users[1].Bandwidth, 1)
}

func TestPostgresGPUVRAMUsageUsesMatchingCapacityAndObservations(t *testing.T) {
	ctx, db := postgresTestStore(t)
	hour := time.Date(2026, 12, 2, 18, 0, 0, 0, db.location)
	now := hour.Add(3 * time.Hour)
	identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "GPU VRAM fixture"}
	id, err := db.Register(ctx, identity, now)
	if err != nil {
		t.Fatal(err)
	}
	frame := func(offset time.Duration, name string, seconds float64, used, total *uint64) *protocol.GPUFrame {
		return &protocol.GPUFrame{TimeNs: hour.Add(offset).UnixNano(), Uuid: name, Name: name,
			ObservedSeconds: seconds, MemoryUsed: used, MemoryTotal: total}
	}
	if err := db.Report(ctx, &protocol.Batch{
		Identity: identity, SentAtNs: now.UnixNano(),
		Gpu: []*protocol.GPUFrame{
			frame(time.Minute, "small", 2, proto.Uint64(10), proto.Uint64(20)),
			frame(time.Minute, "large", 1, proto.Uint64(75), proto.Uint64(100)),
			frame(time.Minute, "unobserved", 7, nil, proto.Uint64(1000)),
			frame(time.Minute, "unknown-capacity", 7, proto.Uint64(50), nil),
			frame(time.Hour+time.Minute, "small", 2, proto.Uint64(0), nil),
			frame(2*time.Hour+time.Minute, "unobserved", 4, nil, nil),
		},
	}, now); err != nil {
		t.Fatal(err)
	}

	read := func(kind string, q Selection) []json.RawMessage {
		t.Helper()
		result, err := db.QuerySummary(ctx, kind, q, now)
		if err != nil {
			t.Fatal(err)
		}
		return result.Rows
	}
	check := func(raw json.RawMessage, field string, want *float64) {
		t.Helper()
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		value, exists := fields[field]
		if !exists {
			t.Fatalf("missing %s in %s", field, raw)
		}
		var got *float64
		if err := json.Unmarshal(value, &got); err != nil {
			t.Fatal(err)
		}
		if want == nil && got != nil || want != nil && (got == nil || math.Abs(*got-*want) > 1e-9) {
			t.Fatalf("unexpected %s=%s in %s", field, value, raw)
		}
	}
	q := Selection{Start: hour, End: now, Servers: []int64{id}, Trend: true, Limit: 10}
	trend := read("gpu_hosts", q)
	if len(trend) != 3 {
		t.Fatalf("expected three buckets: %s", trend)
	}
	wantPercent := proto.Float64(100 * (10*2 + 75) / 140.0)
	check(trend[0], "memory_used_percent", wantPercent)
	check(trend[1], "memory_used_percent", proto.Float64(0))
	check(trend[2], "memory_used_percent", nil)

	q.End = hour.Add(2 * time.Minute)
	partial := read("gpu_hosts", q)
	if len(partial) != 1 {
		t.Fatalf("expected one raw-data bucket: %s", partial)
	}
	check(partial[0], "memory_used_percent", wantPercent)

	q.Trend = false
	if err := db.pool.QueryRow(ctx, "SELECT id FROM gpu_devices WHERE uuid='small'").Scan(&q.GPUID); err != nil {
		t.Fatal(err)
	}
	q.End = now
	device := read("gpu_devices", q)
	if len(device) != 1 {
		t.Fatalf("expected one selected device: %s", device)
	}
	check(device[0], "average_memory_used_bytes", proto.Float64(5))
	check(device[0], "memory_used_observed_card_hours", proto.Float64(4.0/3600))
}
