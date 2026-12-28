package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"google.golang.org/protobuf/proto"

	cfgfile "icps-labhub/internal/config"
	"icps-labhub/panel/config"
	"icps-labhub/protocol"
)

func TestPostgresUpgradeFromInitialSchema(t *testing.T) {
	dsn := os.Getenv("ICPS_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("ICPS_TEST_DATABASE_URL is unset")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(context.Background())
	schema := "icps_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	name := pgx.Identifier{schema}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+name); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(context.Background(), "DROP SCHEMA "+name+" CASCADE")
	initial, err := migrations.ReadFile("migrations/001_initial.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, "SET search_path TO "+name); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, string(initial)); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, "CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()); INSERT INTO schema_migrations(version) VALUES ('001_initial.sql')"); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	query := u.Query()
	query.Set("search_path", schema)
	u.RawQuery = query.Encode()
	db, err := Open(ctx, config.Config{DatabaseURL: u.String(), Timezone: "Asia/Shanghai", MaxConnections: 2})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.migrate(ctx); err != nil {
		t.Fatalf("reapplying migrations: %v", err)
	}
	var count int
	if err := db.pool.QueryRow(ctx, "SELECT count(*) FROM schema_migrations WHERE version IN ('002_gpu_user_observation.sql', '003_overview.sql', '004_notifications.sql')").Scan(&count); err != nil || count != 3 {
		t.Fatalf("upgrade migration count %d: %v", count, err)
	}
	if _, err := db.pool.Exec(ctx, "ALTER TABLE gpu_user_hourly DROP COLUMN core_observed_seconds"); err != nil {
		t.Fatal(err)
	}
	if err := db.migrate(ctx); err == nil || !strings.Contains(err.Error(), "validate aggregate table gpu_user_hourly") {
		t.Fatalf("missing aggregate column should fail schema validation: %v", err)
	}
}

func TestPostgresAgentAlertsDeduplicateAndExpire(t *testing.T) {
	ctx, db := postgresTestStore(t)
	now := time.Date(2026, 12, 7, 4, 0, 0, 0, time.UTC)
	identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "fixture"}
	id, err := db.Register(ctx, identity, now)
	if err != nil {
		t.Fatal(err)
	}
	first := now.Add(-time.Minute)
	item := &protocol.AgentAlert{Component: "disk", Code: "inotify_watch_limit", OccurredAtNs: first.UnixNano(), OccurrenceId: "event-1"}
	report := func(items ...*protocol.AgentAlert) {
		t.Helper()
		batch := &protocol.Batch{Identity: identity, SentAtNs: now.UnixNano(), Alerts: items}
		if err := db.Report(ctx, batch, now); err != nil {
			t.Fatal(err)
		}
	}
	report(item, &protocol.AgentAlert{Component: "disk", Code: "arbitrary_unrecognized_code", OccurredAtNs: first.UnixNano()})
	report(&protocol.AgentAlert{Component: "disk", Code: item.Code, OccurredAtNs: now.UnixNano(), OccurrenceId: "event-2"})
	report(item)
	result, err := db.Notifications(ctx, Selection{Limit: 8, Servers: []int64{id}}, now)
	if err != nil || len(result.Rows) != 2 {
		t.Fatalf("alerts = %+v, error = %v", result, err)
	}
	var row struct {
		ID          string    `json:"id"`
		Source      string    `json:"source"`
		Server      string    `json:"server_id"`
		DisplayName string    `json:"display_name"`
		Severity    string    `json:"severity"`
		Code        string    `json:"code"`
		OccurredAt  time.Time `json:"occurred_at"`
	}
	if err := json.Unmarshal(result.Rows[0], &row); err != nil {
		t.Fatal(err)
	}
	var apiRow map[string]json.RawMessage
	if err := json.Unmarshal(result.Rows[0], &apiRow); err != nil {
		t.Fatal(err)
	}
	if _, exists := apiRow["first_at"]; exists {
		t.Fatalf("obsolete first_at is present in notification response: %s", result.Rows[0])
	}
	if _, exists := apiRow["last_at"]; exists {
		t.Fatalf("obsolete last_at is present in notification response: %s", result.Rows[0])
	}
	if row.ID == "" || row.Source != "agent" || row.Server != strconv.FormatInt(id, 10) || row.DisplayName != "fixture" || row.Severity != "warning" ||
		row.Code != item.Code || !row.OccurredAt.Equal(now) {
		t.Fatalf("unexpected alert: %+v", row)
	}
	if err := json.Unmarshal(result.Rows[1], &row); err != nil || !row.OccurredAt.Equal(first) {
		t.Fatalf("older distinct alert missing or changed: %+v, error=%v", row, err)
	}
	result, err = db.Notifications(ctx, Selection{Limit: 8, Servers: []int64{id + 1}}, now)
	if err != nil || len(result.Rows) != 0 {
		t.Fatalf("unexpected results for other server: %+v, %v", result, err)
	}
	legacy := &protocol.AgentAlert{Component: "disk", Code: item.Code, OccurredAtNs: first.Add(-time.Minute).UnixNano()}
	report(legacy)
	report(legacy)
	result, err = db.Notifications(ctx, Selection{Limit: 8, Servers: []int64{id}}, now)
	if err != nil || len(result.Rows) != 3 {
		t.Fatalf("expected one additional notification after legacy retry, got %d total: %v", len(result.Rows), err)
	}
	expired := now.AddDate(0, 0, 31)
	if err := db.Maintain(ctx, expired); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.pool.QueryRow(ctx, "SELECT count(*) FROM notifications").Scan(&count); err != nil || count != 0 {
		t.Fatalf("expired alert count = %d, error = %v", count, err)
	}
}

func TestPostgresNotificationsSupportGlobalSources(t *testing.T) {
	ctx, db := postgresTestStore(t)
	now := time.Date(2026, 12, 7, 4, 0, 0, 0, time.UTC)
	if err := pgx.BeginFunc(ctx, db.pool, func(tx pgx.Tx) error {
		item := notification{Source: "panel", Component: "test", Code: "fixture", Severity: "warning", OccurredAt: now}
		if err := storeNotification(ctx, tx, item, now); err != nil {
			return err
		}
		return storeNotification(ctx, tx, item, now)
	}); err != nil {
		t.Fatal(err)
	}
	result, err := db.Notifications(ctx, Selection{Limit: 8}, now)
	if err != nil || len(result.Rows) != 1 {
		t.Fatalf("global notifications = %+v, error = %v", result, err)
	}
	var row map[string]any
	if err := json.Unmarshal(result.Rows[0], &row); err != nil {
		t.Fatal(err)
	}
	if row["source"] != "panel" || row["server_id"] != nil || row["display_name"] != nil {
		t.Fatalf("unexpected global notification: %+v", row)
	}
	filtered, err := db.Notifications(ctx, Selection{Limit: 8, Servers: []int64{1}}, now)
	if err != nil || len(filtered.Rows) != 0 {
		t.Fatalf("global notifications in server filter = %+v, error = %v", filtered, err)
	}
}

func postgresTestStore(t *testing.T) (context.Context, *Store) {
	t.Helper()
	dsn := os.Getenv("ICPS_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("ICPS_TEST_DATABASE_URL is unset")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	schema := "icps_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+pgx.Identifier{schema}.Sanitize()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		drop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := admin.Exec(drop, "DROP SCHEMA "+pgx.Identifier{schema}.Sanitize()+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
		t.Fatal("test database must be a PostgreSQL URL")
	}
	query := u.Query()
	query.Set("search_path", schema)
	u.RawQuery = query.Encode()
	policy := config.Retention{DetailDays: 90}
	db, err := Open(ctx, config.Config{DatabaseURL: u.String(), Timezone: "Asia/Shanghai", MaxConnections: 4,
		OnlineTimeout: cfgfile.Duration(150 * time.Second), Network: policy, GPU: policy, CPU: policy, Disk: policy, GPUWeights: config.Weights{Memory: 5, Core: 3, Bandwidth: 2}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return ctx, db
}

func TestPostgresNetworkTrendDistinguishesZeroAndMissing(t *testing.T) {
	ctx, db := postgresTestStore(t)
	start := time.Date(2026, 12, 2, 0, 0, 0, 0, db.location)
	now := start.Add(4 * time.Hour)
	report := func(name string, network ...*protocol.NetworkSample) int64 {
		t.Helper()
		identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: name}
		id, err := db.Register(ctx, identity, start)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Report(ctx, &protocol.Batch{
			Identity: identity, SentAtNs: now.UnixNano(), Network: network,
			Accounts: []*protocol.Account{{Uid: 1001, Name: "alpha"}},
		}, now); err != nil {
			t.Fatal(err)
		}
		return id
	}
	sample := func(hour int, uid uint32, addr string, bytes uint64) *protocol.NetworkSample {
		at := start.Add(time.Duration(hour)*time.Hour + 15*time.Minute)
		return &protocol.NetworkSample{TimeNs: at.UnixNano(), Uid: uid, Family: 2, Raddr: addr, RecvBytes: bytes}
	}
	server := report("fixture-a", sample(0, 1001, "10.0.0.2", 100), sample(1, 50, "8.8.8.8", 200), sample(3, 1001, "8.8.8.8", 300))
	report("fixture-b", sample(2, 1001, "8.8.8.8", 400))
	selection := Selection{Start: start, End: start.AddDate(0, 0, 1), Servers: []int64{server}, Scope: "public", Limit: 20, Trend: true}
	type bucket struct {
		hour  int
		bytes string
	}
	assertTrend := func(q Selection, expected ...bucket) {
		t.Helper()
		result, err := db.QuerySummary(ctx, "network", q, now)
		if err != nil || len(result.Rows) != len(expected) {
			t.Fatalf("expected %v, got %+v: %v", expected, result, err)
		}
		for i, raw := range result.Rows {
			var row struct {
				Start time.Time `json:"bucket_start"`
				Bytes string    `json:"ipv4_down_bytes"`
			}
			if err := json.Unmarshal(raw, &row); err != nil || row.Start.In(db.location).Hour() != expected[i].hour || row.Bytes != expected[i].bytes {
				t.Fatalf("expected bucket %v, got %s: %v", expected[i], raw, err)
			}
		}
	}
	assertTrend(selection, bucket{0, "0"}, bucket{1, "0"}, bucket{3, "300"})
	selection.Username = "alpha"
	assertTrend(selection, bucket{0, "0"}, bucket{1, "0"}, bucket{3, "300"})
	selection.Username = ""
	selection.UserMode = "selected"
	assertTrend(selection)
	selection.UserMode = "default"
	selection.Start, selection.End = start.Add(10*time.Minute), start.Add(20*time.Minute)
	assertTrend(selection, bucket{0, "0"})
	selection.Start, selection.End = start.Add(20*time.Minute), start.Add(time.Hour+10*time.Minute)
	assertTrend(selection)
}

func TestPostgresBatchRollbackAndRetainedSummaries(t *testing.T) {
	ctx, db := postgresTestStore(t)
	loc := db.location
	hour := time.Date(2026, 12, 2, 8, 0, 0, 0, loc)
	now := hour.Add(2 * time.Hour)
	at := hour.Add(time.Minute).UnixNano()
	identity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "fixture"}
	server, err := db.Register(ctx, identity, now)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := db.Register(ctx, identity, now); err != nil || again != server {
		t.Fatalf("UUID registered as %d and %d: %v", server, again, err)
	}
	gpuProcess := func(uid uint32, pid int32, memory uint64) *protocol.GPUProcess {
		zero := uint32(0)
		return &protocol.GPUProcess{Process: &protocol.Process{Uid: uid, Pid: pid}, MemoryUsed: &memory, SmUtilization: &zero, MemoryUtilization: &zero}
	}
	count := int32(2)
	disk := &protocol.DiskSample{TimeNs: at, Uid: 1001, HomePath: "/home/alpha", UsedBytes: 4096}
	batch := &protocol.Batch{Identity: identity, SentAtNs: hour.Add(2 * time.Minute).UnixNano(),
		Accounts: []*protocol.Account{{Uid: 1001, Name: "alpha"}, {Uid: 1002, Name: "beta"}},
		Network:  []*protocol.NetworkSample{{TimeNs: at, Uid: 1001, Family: 10, Raddr: "::ffff:8.8.8.8", RecvBytes: 9007199254740993, RecvOps: 1}},
		Gpu: []*protocol.GPUFrame{{TimeNs: at, Uuid: "fixture", Name: "NVIDIA fixture", ProcessCount: &count, ObservedSeconds: 1, GpuUtilization: proto.Uint32(20),
			Processes: []*protocol.GPUProcess{gpuProcess(1001, 10, 30), gpuProcess(1002, 11, 10)}}},
		CpuHosts: []*protocol.CPUHost{{TimeNs: at, ObservedSeconds: 60, Cpu: &protocol.CPUTicks{User: 20, Idle: 80},
			Memory: &protocol.HostMemory{TimeNs: at, ObservedSeconds: 60, Total: proto.Uint64(1000), Available: proto.Uint64(800)}}},
		Disk: []*protocol.DiskSample{disk},
	}
	if err := db.Report(ctx, batch, now); err != nil {
		t.Fatal(err)
	}
	duplicate := &protocol.Batch{Identity: identity, SentAtNs: batch.SentAtNs, Network: batch.Network, Disk: []*protocol.DiskSample{disk}}
	if err := db.Report(ctx, duplicate, now); err == nil {
		t.Fatal("duplicate disk sample should roll back network COPY")
	}
	selection := Selection{Start: hour, End: hour.Add(time.Hour), Servers: []int64{server}, Scope: "public", Limit: 20}
	checkBytes := func(q Selection, endpointKind string, detail bool, sampleTime time.Time) {
		t.Helper()
		var result Results
		var err error
		field := "ipv4_down_bytes"
		if detail {
			result, err = db.QueryDetails(ctx, endpointKind, q, sampleTime)
			field = "recv_bytes"
		} else {
			result, err = db.QuerySummary(ctx, endpointKind, q, sampleTime)
		}
		if err != nil || len(result.Rows) != 1 {
			t.Fatalf("%s returned %d rows: %v", endpointKind, len(result.Rows), err)
		}
		var row map[string]any
		if err := json.Unmarshal(result.Rows[0], &row); err != nil {
			t.Fatal(err)
		}
		if row[field] != "9007199254740993" {
			t.Fatalf("wrong or imprecise %s: %s", field, result.Rows[0])
		}
	}
	checkBytes(selection, "network", false, now)
	partial := selection
	partial.End = hour.Add(2 * time.Minute)
	checkBytes(partial, "network", false, now)
	checkBytes(partial, "network", true, now)
	later := hour.Add(time.Hour + time.Minute).UnixNano()
	if err := db.Report(ctx, &protocol.Batch{
		Identity: identity, SentAtNs: now.UnixNano(),
		Network: []*protocol.NetworkSample{
			{TimeNs: later, Uid: 1001, Family: 2, Raddr: "8.8.4.4", RecvBytes: 7},
			{TimeNs: later, Uid: 1002, Family: 2, Raddr: "8.8.8.8", RecvBytes: 3},
			{TimeNs: later, Uid: 1002, Family: 2, Raddr: "10.1.2.3", RecvBytes: 40},
		},
		Gpu: []*protocol.GPUFrame{{TimeNs: later, Uuid: "fixture", Name: "NVIDIA fixture", ObservedSeconds: 3, GpuUtilization: proto.Uint32(80)}},
		CpuHosts: []*protocol.CPUHost{{TimeNs: later, ObservedSeconds: 60, Cpu: &protocol.CPUTicks{User: 180, Idle: 20},
			Memory: &protocol.HostMemory{TimeNs: later, ObservedSeconds: 180, Total: proto.Uint64(1000), Available: proto.Uint64(400)}}},
		Disk: []*protocol.DiskSample{{TimeNs: later, Uid: 1001, HomePath: disk.HomePath, UsedBytes: 8192}},
	}, now); err != nil {
		t.Fatal(err)
	}
	trend := selection
	trend.End = now
	trend.Trend = true
	assertTrend := func(q Selection, grain string, counts ...string) {
		t.Helper()
		result, err := db.QuerySummary(ctx, "network", q, now)
		if err != nil || len(result.Rows) != len(counts) || result.NextOffset != nil {
			t.Fatalf("trend returned %+v: %v", result, err)
		}
		for i, raw := range result.Rows {
			var row struct {
				Start time.Time `json:"bucket_start"`
				End   time.Time `json:"bucket_end"`
				Grain string    `json:"granularity"`
				Bytes string    `json:"ipv4_down_bytes"`
			}
			if err := json.Unmarshal(raw, &row); err != nil || row.Grain != grain || row.Bytes != counts[i] || !row.End.After(row.Start) {
				t.Fatalf("invalid trend bucket %s: %v", raw, err)
			}
		}
	}
	assertTrend(trend, "hour", "9007199254740993", "10")
	trend.Scope = "reserved"
	assertTrend(trend, "hour", "0", "40")
	trend.Scope = "public"
	trend.Start = hour.AddDate(0, 0, -6)
	assertTrend(trend, "6h", "9007199254741003")
	trend.Start = time.Unix(0, 0)
	trend.All = true
	assertTrend(trend, "hour", "9007199254740993", "10")
	trend.Start = hour.AddDate(0, 0, -29)
	trend.All = false
	assertTrend(trend, "day", "9007199254741003")
	for _, tc := range []struct {
		kind, field string
		want        float64
	}{
		{"gpu_hosts", "gpu_utilization_percent", 65.0},
		{"cpu_hosts", "utilization_percent", 200.0 / 3.0},
		{"memory_hosts", "average_used_bytes", 500.0},
		{"disk_history", "average_bytes", 6144},
	} {
		result, err := db.QuerySummary(ctx, tc.kind, trend, now)
		if err != nil || len(result.Rows) != 1 {
			t.Fatalf("%s trend: %+v, %v", tc.kind, result, err)
		}
		var row map[string]json.RawMessage
		if err := json.Unmarshal(result.Rows[0], &row); err != nil {
			t.Fatal(err)
		}
		value, err := strconv.ParseFloat(strings.Trim(string(row[tc.field]), "\""), 64)
		if err != nil || math.Abs(value-tc.want) > 1e-9 {
			t.Fatalf("%s trend %s, expected %s=%v: %v", tc.kind, result.Rows[0], tc.field, tc.want, err)
		}
	}
	for _, kind := range []string{"gpu_devices", "gpu_users", "cpu_users", "memory_users"} {
		if _, err := db.QuerySummary(ctx, kind, trend, now); err != nil {
			t.Fatalf("%s trend: %v", kind, err)
		}
	}
	gpu, err := db.QuerySummary(ctx, "gpu_users", selection, now)
	if err != nil || len(gpu.Rows) != 2 {
		t.Fatalf("GPU shares: %v, %v", gpu, err)
	}
	var shares map[string]float64
	// Check just the numeric fields and ignore text identifiers.
	var first struct {
		Memory float64 `json:"memory_card_hours"`
		Core   float64 `json:"core_card_hours"`
	}
	if err := json.Unmarshal(gpu.Rows[0], &first); err != nil {
		t.Fatal(err)
	}
	shares = map[string]float64{"memory": first.Memory * 3600, "core": first.Core * 3600}
	if shares["memory"] != 0.75 || shares["core"] != 0.5 {
		t.Fatalf("GPU shares incorrect: %v", shares)
	}
	secondIdentity := &protocol.Identity{Uuid: uuid.NewString(), DisplayName: "second fixture"}
	secondServer, err := db.Register(ctx, secondIdentity, now)
	if err != nil {
		t.Fatal(err)
	}
	oneProcess := int32(1)
	secondBatch := &protocol.Batch{Identity: secondIdentity, SentAtNs: batch.SentAtNs,
		Accounts: []*protocol.Account{{Uid: 2001, Name: "alpha"}},
		Gpu: []*protocol.GPUFrame{{TimeNs: at, Uuid: "second-gpu", Name: "other model", ProcessCount: &oneProcess, ObservedSeconds: 1,
			Processes: []*protocol.GPUProcess{gpuProcess(2001, 12, 30)}}},
	}
	if err := db.Report(ctx, secondBatch, now); err != nil {
		t.Fatal(err)
	}
	allServers := selection
	allServers.Servers = nil
	allGPU, err := db.QuerySummary(ctx, "gpu_users", allServers, now)
	if err != nil || len(allGPU.Rows) != 3 {
		t.Fatalf("GPU users across servers: %v, %v", allGPU, err)
	}
	identities := make(map[string]bool)
	for _, raw := range allGPU.Rows {
		var row struct {
			ServerID string `json:"server_id"`
			UID      int    `json:"uid"`
		}
		if err := json.Unmarshal(raw, &row); err != nil {
			t.Fatal(err)
		}
		identities[fmt.Sprintf("%s:%d", row.ServerID, row.UID)] = true
	}
	if !identities[fmt.Sprintf("%d:1001", server)] || !identities[fmt.Sprintf("%d:1002", server)] || !identities[fmt.Sprintf("%d:2001", secondServer)] {
		t.Fatalf("GPU users lost server or UID identity: %s", allGPU.Rows)
	}
	if err := db.Report(ctx, &protocol.Batch{
		Identity: identity, SentAtNs: now.UnixNano(),
		Gpu: []*protocol.GPUFrame{
			{TimeNs: at, Uuid: "third-gpu", Name: "NVIDIA fixture", ProcessCount: &oneProcess, ObservedSeconds: 2,
				Processes: []*protocol.GPUProcess{gpuProcess(1002, 13, 30)}},
			{TimeNs: at, Uuid: "fourth-gpu", Name: "other model", ProcessCount: &oneProcess, ObservedSeconds: 3,
				Processes: []*protocol.GPUProcess{gpuProcess(1002, 14, 30)}},
		},
	}, now); err != nil {
		t.Fatal(err)
	}
	model := "NVIDIA fixture"
	modelSelection := allServers
	modelSelection.GPUModel = &model
	checkModel := func(q Selection, wantUID int, wantMemorySeconds float64, wantNext bool) {
		t.Helper()
		result, err := db.QuerySummary(ctx, "gpu_users", q, now)
		if err != nil || len(result.Rows) != 1 || (result.NextOffset != nil) != wantNext {
			t.Fatalf("GPU model page returned %+v: %v", result, err)
		}
		var row struct {
			Server string  `json:"server_id"`
			UID    int     `json:"uid"`
			Memory float64 `json:"memory_card_hours"`
		}
		if err := json.Unmarshal(result.Rows[0], &row); err != nil || row.Server != strconv.FormatInt(server, 10) ||
			row.UID != wantUID || math.Abs(row.Memory*3600-wantMemorySeconds) > 1e-9 {
			t.Fatalf("GPU model row %s: %v", result.Rows[0], err)
		}
	}
	modelSelection.Limit = 1
	checkModel(modelSelection, 1002, 2.25, true)
	modelSelection.End = partial.End
	checkModel(modelSelection, 1002, 2.25, true)
	modelSelection.UserMode = "selected"
	modelSelection.UIDs = []int64{1001}
	checkModel(modelSelection, 1001, 0.75, false)
	modelSelection.UserMode = ""
	modelSelection.UIDs = nil
	if err := db.pool.QueryRow(ctx, "SELECT id FROM gpu_devices WHERE uuid='third-gpu'").Scan(&modelSelection.GPUID); err != nil {
		t.Fatal(err)
	}
	checkModel(modelSelection, 1002, 2, false)
	if err := db.pool.QueryRow(ctx, "SELECT id FROM gpu_devices WHERE uuid='fourth-gpu'").Scan(&modelSelection.GPUID); err != nil {
		t.Fatal(err)
	}
	if result, err := db.QuerySummary(ctx, "gpu_users", modelSelection, now); err != nil || len(result.Rows) != 0 {
		t.Fatalf("a device of another model should be excluded: %+v, %v", result, err)
	}
	future := now.AddDate(0, 0, 91)
	if err := db.Maintain(ctx, future); err != nil {
		t.Fatal(err)
	}
	checkBytes(selection, "network", false, future)
	expired, err := db.QueryDetails(ctx, "network", selection, future)
	if err != nil || len(expired.Rows) != 0 || len(expired.Coverage) != 1 || expired.Coverage[0].Source != "unavailable" {
		t.Fatalf("expired details returned %+v, %v", expired, err)
	}
}
