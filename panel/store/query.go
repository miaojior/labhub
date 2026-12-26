package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"icps-labhub/panel/config"
)

type Selection struct {
	Start, End time.Time
	Servers    []int64
	UIDs       []int64
	UserMode   string
	Username   string
	Scope      string
	IP         netip.Addr
	GPUID      int64
	GPUModel   *string
	ByHour     bool
	Trend      bool
	All        bool
	Limit      int
	Offset     int
}

type Coverage struct {
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	Source string    `json:"source"`
}

type Results struct {
	Rows       []json.RawMessage `json:"rows"`
	Coverage   []Coverage        `json:"coverage,omitempty"`
	NextOffset *int              `json:"next_offset,omitempty"`
}

type parameters []any

func (p *parameters) add(value any, sqlType string) string {
	*p = append(*p, value)
	return "$" + strconv.Itoa(len(*p)) + "::" + sqlType
}

func (p *parameters) scope(column string, includeIDs []int64) string {
	if len(includeIDs) == 0 {
		return "true"
	}
	return column + "=ANY(" + p.add(includeIDs, "bigint[]") + ")"
}

func (p *parameters) time(column string, start, end time.Time) string {
	return column + ">=" + p.add(start, "timestamptz") + " AND " + column + "<" + p.add(end, "timestamptz")
}

func detailCutoff(now time.Time, loc *time.Location, days int) time.Time {
	if days == 0 {
		return time.Time{}
	}
	return beginningOfDay(now, loc).AddDate(0, 0, -days)
}

func buckets(parts []sourceRange, retains config.Retention, now time.Time, loc *time.Location) ([]sourceRange, []Coverage) {
	var available []sourceRange
	var coverage []Coverage
	for _, part := range parts {
		// These cutoffs fall on natural midnight, hence also on an hour boundary.
		for part.Start.Before(part.End) {
			current := part
			rawCutoff := detailCutoff(now, loc, retains.DetailDays)
			hourlyCutoff := detailCutoff(now, loc, retains.HourlyDays)
			for _, cut := range []time.Time{rawCutoff, hourlyCutoff} {
				if cut.After(current.Start) && cut.Before(current.End) {
					current.End = cut
				}
			}
			source := "unavailable"
			if current.Hourly && !current.Start.Before(hourlyCutoff) {
				source = "hourly"
			} else if !current.Start.Before(rawCutoff) {
				source = "detail"
				current.Hourly = false
			}
			if source != "unavailable" {
				available = append(available, current)
			}
			last := len(coverage) - 1
			if last >= 0 && coverage[last].Source == source && coverage[last].End.Equal(current.Start) {
				coverage[last].End = current.End
			} else {
				coverage = append(coverage, Coverage{current.Start, current.End, source})
			}
			part.Start = current.End
		}
	}
	return available, coverage
}

func identityJoin(base, at string) string {
	return ` LEFT JOIN LATERAL (
	    SELECT name FROM user_accounts WHERE server_id=` + base + `.server_id AND uid=` + base + `.uid
	    AND valid_from<=` + at + ` ORDER BY valid_from DESC LIMIT 1
	) account ON true`
}

func userFilter(p *parameters, q Selection, alias string) string {
	if q.Username != "" {
		return "account.name=" + p.add(q.Username, "text")
	}
	switch q.UserMode {
	case "all":
		return "true"
	case "selected":
		if len(q.UIDs) == 0 {
			return "false"
		}
		return p.scope(alias+".uid", q.UIDs)
	default:
		return "(" + alias + ".uid=0 OR " + alias + ".uid>=1000)"
	}
}

func (s *Store) summarySource(p *parameters, q Selection, a aggregate, parts []sourceRange, tables []string, memory bool, gpuModelFilter string) string {
	var queries []string
	for _, part := range parts {
		if part.Hourly {
			queries = append(queries, "SELECT "+strings.Join(a.columns(), ",")+" FROM "+a.table+
				" WHERE "+p.scope("server_id", q.Servers)+" AND "+p.time("hour", part.Start, part.End)+gpuModelFilter)
			continue
		}
		sources := make(map[string]string)
		if a.minuteTable != "" {
			columns := strings.Replace(strings.Join(a.columns(), ","), ",hour,", ",date_trunc('hour',minute,$1) AS hour,", 1)
			queries = append(queries, "SELECT "+columns+" FROM "+a.minuteTable+
				" WHERE "+p.scope("server_id", q.Servers)+" AND "+p.time("minute", part.Start, part.End)+gpuModelFilter)
		}
		for _, t := range tables {
			field := "timestamp"
			if memory {
				field = "memory_sample_time"
			}
			condition := p.time(field, part.Start, part.End)
			if a.minuteTable != "" {
				// New detail rows are already represented in the minute rollup.
				condition += " AND NOT bucketed"
			}
			if memory {
				// CPU windows are capped at one hour; this extra predicate prunes date partitions.
				condition += " AND " + p.time("timestamp", part.Start.Add(-time.Hour), part.End.Add(time.Hour))
			}
			sources[t] = "(SELECT * FROM " + t + " WHERE " + p.scope("server_id", q.Servers) + " AND " + condition + gpuModelFilter + ")"
		}
		queries = append(queries, "SELECT "+strings.Join(a.columns(), ",")+" FROM ("+a.collectSQL(sources)+") AS detail")
	}
	return strings.Join(queries, " UNION ALL ")
}

type summarySpec struct {
	rollup     aggregate
	tables     []string
	metric     string
	users      bool
	memory     bool
	dimensions string
	statistics string
	present    string
}

const cpuUserStats = `(sum(x.cpu_user)::numeric+sum(x.cpu_system))/3600000000000.0 AS core_hours,
    sum(x.cpu_user)::text AS user_ns,sum(x.cpu_system)::text AS system_ns`
const memoryUserStats = `sum(x.memory_pss_integral)/3865470566400.0 AS gib_hours,
    sum(x.swap_pss_integral)/3865470566400.0 AS swap_gib_hours,
    CASE WHEN count(DISTINCT x.server_id)=1 THEN max(x.memory_pss_max)::text END AS peak_pss_bytes,
    CASE WHEN count(DISTINCT x.server_id)=1 THEN max(x.swap_pss_max)::text END AS peak_swap_pss_bytes`
const cpuHostStats = `sum(x.observed_seconds) AS observed_seconds,
    100.0*(t.total-sum(x.cpu_idle)-sum(x.cpu_iowait))/nullif(t.total,0) AS utilization_percent,
    100.0*sum(x.cpu_idle)/nullif(t.total,0) AS idle_percent,
    100.0*sum(x.cpu_iowait)/nullif(t.total,0) AS iowait_percent`
const memoryHostStats = `sum(x.memory_observed_seconds) AS observed_seconds,
    sum(x.memory_total_integral)/nullif(sum(x.memory_observed_seconds),0) AS average_total_bytes,
    sum(x.memory_used_integral)/nullif(sum(x.memory_observed_seconds),0) AS average_used_bytes,
    max(x.memory_used_max)::text AS peak_used_bytes,
    sum(x.swap_total_integral)/nullif(sum(x.swap_observed_seconds),0) AS average_swap_total_bytes,
    sum(x.swap_used_integral)/nullif(sum(x.swap_observed_seconds),0) AS average_swap_used_bytes,
    max(x.swap_used_max)::text AS peak_swap_used_bytes`

const gpuDeviceStats = `sum(x.observed_seconds)/3600 AS observed_card_hours,
		sum(x.occupied_seconds)/3600 AS occupied_card_hours,
		sum(x.idle_seconds)/3600 AS idle_card_hours,
		100*sum(x.occupied_seconds)/nullif(sum(x.occupancy_observed_seconds),0) AS occupancy_percent,
		100*sum(x.idle_seconds)/nullif(sum(x.occupancy_observed_seconds),0) AS idle_percent,
		sum(x.gpu_utilization_integral)/nullif(sum(x.gpu_utilization_seconds),0) AS gpu_utilization_percent,
		sum(x.memory_utilization_integral)/nullif(sum(x.memory_utilization_seconds),0) AS memory_utilization_percent,
		sum(x.encoder_utilization_integral)/nullif(sum(x.encoder_utilization_seconds),0) AS encoder_utilization_percent,
		sum(x.decoder_utilization_integral)/nullif(sum(x.decoder_utilization_seconds),0) AS decoder_utilization_percent,
		sum(x.memory_used_integral)/nullif(sum(x.memory_used_seconds),0) AS average_memory_used_bytes,
		max(x.memory_used_max)::text AS peak_memory_used_bytes`

const gpuMemoryUsedPercent = `100 * sum(x.memory_used_integral) FILTER (WHERE d.memory_total > 0) /
		nullif(sum(x.memory_used_seconds * d.memory_total) FILTER (WHERE d.memory_total > 0), 0) AS memory_used_percent`

const networkByteStats = `coalesce(sum(x.recv_bytes) FILTER(WHERE (%[1]s) AND x.family=2),0)::text AS ipv4_down_bytes,
		coalesce(sum(x.send_bytes) FILTER(WHERE (%[1]s) AND x.family=2),0)::text AS ipv4_up_bytes,
		coalesce(sum(x.recv_bytes) FILTER(WHERE (%[1]s) AND x.family=10),0)::text AS ipv6_down_bytes,
		coalesce(sum(x.send_bytes) FILTER(WHERE (%[1]s) AND x.family=10),0)::text AS ipv6_up_bytes,
		coalesce(sum(x.recv_bytes) FILTER(WHERE (%[1]s) AND x.family NOT IN (2,10)),0)::text AS unknown_down_bytes,
		coalesce(sum(x.send_bytes) FILTER(WHERE (%[1]s) AND x.family NOT IN (2,10)),0)::text AS unknown_up_bytes`

var summarySpecs = map[string]summarySpec{
	"network": {rollup: networkRollup, tables: []string{networkTable}, metric: "network", users: true, present: "true"},
	"gpu_users": {rollup: gpuUserRollup, tables: []string{deviceTable, gpuProcTable}, metric: "gpu", users: true, present: "true",
		statistics: `sum(x.occupied_seconds)/3600 AS occupied_card_hours,
		sum(x.memory_equivalent_seconds)/3600 AS memory_card_hours,
		sum(x.core_equivalent_seconds)/3600 AS core_card_hours,
		sum(x.bandwidth_equivalent_seconds)/3600 AS bandwidth_card_hours`},
	"gpu_devices": {rollup: gpuDeviceRollup, tables: []string{deviceTable, gpuProcTable}, metric: "gpu", present: "true", dimensions: "x.gpu_id",
		statistics: gpuDeviceStats + ",sum(x.memory_used_seconds)/3600 AS memory_used_observed_card_hours"},
	"gpu_hosts": {rollup: gpuDeviceRollup, tables: []string{deviceTable, gpuProcTable}, metric: "gpu", dimensions: "x.server_id", present: "true",
		statistics: gpuDeviceStats + "," + gpuMemoryUsedPercent},
	"cpu_users":    {rollup: cpuUserRollup, tables: []string{cpuProcTable}, metric: "cpu", users: true, present: "x.cpu_user IS NOT NULL", statistics: cpuUserStats},
	"cpu_hosts":    {rollup: cpuHostRollup, tables: []string{cpuHostTable}, metric: "cpu", dimensions: "x.server_id", present: "x.cpu_user IS NOT NULL", statistics: cpuHostStats},
	"memory_users": {rollup: cpuUserRollup, tables: []string{cpuProcTable}, metric: "memory", memory: true, users: true, present: "x.memory_pss_integral IS NOT NULL OR x.swap_pss_integral IS NOT NULL", statistics: memoryUserStats},
	"memory_hosts": {rollup: cpuHostRollup, tables: []string{cpuHostTable}, metric: "memory", memory: true, dimensions: "x.server_id", present: "x.memory_used_integral IS NOT NULL OR x.swap_used_integral IS NOT NULL", statistics: memoryHostStats},
	"disk_history": {rollup: diskRollup, tables: []string{diskTable}, metric: "disk", dimensions: "x.server_id,x.uid,account.name", present: "true",
		statistics: `min(x.min_bytes)::text AS min_bytes,max(x.max_bytes)::text AS max_bytes,
		(sum(x.sum_bytes)/nullif(sum(x.sample_count),0))::text AS average_bytes,sum(x.sample_count) AS sample_count,
		CASE WHEN bool_and(x.home_path IS NOT NULL) AND count(DISTINCT x.home_path)=1 THEN min(x.home_path) END AS home_path`},
}

func (s *Store) QuerySummary(ctx context.Context, kind string, q Selection, now time.Time) (Results, error) {
	spec, ok := summarySpecs[kind]
	if !ok {
		return Results{}, errors.New("unknown summary metric")
	}
	parts, coverage := buckets(splitRange(q.Start, q.End, s.location, false), retentionFor(s.config, spec.metric), now, s.location)
	if len(parts) == 0 {
		return Results{Rows: []json.RawMessage{}, Coverage: coverage}, nil
	}
	p := parameters{s.config.Timezone}
	gpuModelFilter := ""
	if kind == "gpu_users" && q.GPUModel != nil {
		// Filter whole devices before either hourly or raw aggregation, preserving each card's user shares.
		gpuModelFilter = " AND gpu_id IN (SELECT id FROM gpu_devices WHERE name=" + p.add(*q.GPUModel, "text") + ")"
	}
	input := s.summarySource(&p, q, spec.rollup, parts, spec.tables, spec.memory, gpuModelFilter)
	joined := "source x"
	filter := "(" + spec.present + ")"
	var keys, selected []string
	// These metrics keep their per-resource statistics until the final trend sum.
	keepDimensions := !q.Trend || kind == "gpu_users" || kind == "memory_hosts" || kind == "disk_history"
	if spec.users || kind == "disk_history" {
		if keepDimensions || q.Username != "" {
			joined += identityJoin("x", "x.hour")
		}
		filter += " AND " + userFilter(&p, q, "x")
	}
	if spec.users && keepDimensions {
		if kind == "gpu_users" || len(q.Servers) == 1 {
			keys = append(keys, "x.server_id", "x.uid", "account.name")
			selected = append(selected, "x.server_id::text AS server_id", "x.uid", "account.name AS username")
		} else {
			keys = append(keys, "(CASE WHEN account.name IS NULL THEN x.server_id END)", "(CASE WHEN account.name IS NULL THEN x.uid END)", "account.name")
			selected = append(selected, keys[0]+"::text AS server_id", keys[1]+" AS uid", "account.name AS username")
		}
	} else if spec.dimensions != "" && keepDimensions {
		keys = append(keys, strings.Split(spec.dimensions, ",")...)
		for _, dim := range keys {
			switch dim {
			case "x.server_id":
				selected = append(selected, "x.server_id::text AS server_id")
			case "x.gpu_id":
				selected = append(selected, "x.gpu_id::text AS gpu_id")
			case "account.name":
				selected = append(selected, "account.name AS username")
			default:
				selected = append(selected, dim)
			}
		}
	}
	if kind == "gpu_devices" && keepDimensions {
		joined += " JOIN gpu_devices d ON d.id=x.gpu_id"
		keys = append(keys, "d.server_id", "d.uuid", "d.name", "d.memory_total")
		selected = append(selected, "d.server_id::text AS server_id", "d.uuid", "d.name", "d.memory_total::text AS memory_total_bytes")
	}
	if kind == "gpu_hosts" {
		joined += " JOIN gpu_devices d ON d.id=x.gpu_id"
	}
	if kind == "network" {
		if q.Scope != "all" {
			var scope int16 = 1
			if q.Scope == "reserved" {
				scope = 2
			}
			filter += " AND x.address_scope=" + p.add(scope, "smallint")
		}
		byteFilter := "true"
		if q.Trend && (q.UserMode != "selected" || len(q.UIDs) > 0 || q.Username != "") {
			// Keep observed buckets and apply user and address filters only to the bytes.
			byteFilter, filter = filter, "true"
		}
		spec.statistics = fmt.Sprintf(networkByteStats, byteFilter)
	}
	if q.GPUID != 0 && spec.metric == "gpu" {
		filter += " AND x.gpu_id=" + p.add(q.GPUID, "bigint")
	}
	if q.ByHour {
		keys = append(keys, "x.hour")
		selected = append(selected, "x.hour")
	}
	source := "WITH config AS (SELECT $1::text AS zone), source AS (" + input + ")"
	if q.Trend {
		source += trendGrain(&p, q, joined, filter)
		joined += " CROSS JOIN grain"
		selected = append(selected, trendStart+" AS bucket_start", "grain.granularity")
		keys = append(keys, "grain.granularity", "bucket_start")
	}
	if kind == "cpu_hosts" {
		// All eight categories share the same aggregate denominator.
		spec.statistics = strings.ReplaceAll(spec.statistics, "t.total", "(sum(x.cpu_user)+sum(x.cpu_system)+sum(x.cpu_nice)+sum(x.cpu_idle)+sum(x.cpu_iowait)+sum(x.cpu_irq)+sum(x.cpu_softirq)+sum(x.cpu_steal))")
	}
	// Apply grouping and filters before pagination; GPU weights are display-time parameters.
	query := source + " SELECT " + strings.Join(selected, ",") + "," + spec.statistics +
		" FROM " + joined + " WHERE " + filter + " GROUP BY " + strings.Join(keys, ",")
	if !q.Trend {
		query += " ORDER BY " + strings.Join(keys, ",")
	}
	if kind == "gpu_users" {
		w := s.config.GPUWeights
		weighted := func(metric string, weight float64) string {
			if weight == 0 {
				return "0"
			}
			return metric + "*" + p.add(weight, "double precision")
		}
		query = "SELECT stats.*, (" + weighted("memory_card_hours", w.Memory) + "+" + weighted("core_card_hours", w.Core) + "+" +
			weighted("bandwidth_card_hours", w.Bandwidth) + ")/" + p.add(w.Memory+w.Core+w.Bandwidth, "double precision") +
			" AS combined_card_hours FROM (" + query + ") stats"
		if !q.Trend {
			order := summaryOrder(q)
			if q.GPUModel != nil && !q.ByHour {
				order = append([]string{"combined_card_hours DESC NULLS LAST", "memory_card_hours DESC"}, order...)
			}
			query += " ORDER BY " + strings.Join(order, ",")
		}
	}
	if q.Trend {
		query = trendPage(query, kind)
	}
	return s.readPage(ctx, query, p, q, coverage)
}

func summaryOrder(q Selection) []string {
	order := []string{"server_id", "uid", "username"}
	if q.ByHour {
		order = append(order, "hour")
	}
	return order
}

func (s *Store) readPage(ctx context.Context, query string, p parameters, q Selection, coverage []Coverage) (Results, error) {
	limit := p.add(q.Limit+1, "integer")
	offset := p.add(q.Offset, "integer")
	result, err := readRows(ctx, s.pool, query+" LIMIT "+limit+" OFFSET "+offset, p...)
	result.Coverage = coverage
	if err != nil {
		return result, err
	}
	if len(result.Rows) > q.Limit {
		result.Rows = result.Rows[:q.Limit]
		next := q.Offset + q.Limit
		result.NextOffset = &next
	}
	return result, nil
}

func readRows(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, query string, args ...any) (Results, error) {
	result := Results{Rows: []json.RawMessage{}}
	rows, err := db.Query(ctx, "SELECT to_jsonb(page) FROM ("+query+") AS page", args...)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return result, err
		}
		result.Rows = append(result.Rows, json.RawMessage(raw))
	}
	return result, rows.Err()
}

func (s *Store) Servers(ctx context.Context, q Selection, now time.Time) (Results, error) {
	p := parameters{}
	return s.readPage(ctx, `SELECT id::text AS id,uuid,display_name,last_seen,last_seen>=`+
		p.add(now.Add(-s.config.OnlineTimeout.Value()), "timestamptz")+" AS online FROM servers ORDER BY id", p, q, nil)
}

func (s *Store) Users(ctx context.Context, q Selection, now time.Time) (Results, error) {
	parts, coverage := buckets(splitRange(q.Start, q.End, s.location, false), s.config.Network, now, s.location)
	if len(parts) == 0 {
		return Results{Rows: []json.RawMessage{}, Coverage: coverage}, nil
	}
	p := parameters{s.config.Timezone}
	var input []string
	for _, part := range parts {
		field, table := "timestamp", networkTable
		if part.Hourly {
			field, table = "hour", networkRollup.table
		}
		input = append(input, "SELECT DISTINCT server_id,uid,date_trunc('hour',"+field+",$1) AS hour FROM "+table+
			" WHERE "+p.scope("server_id", q.Servers)+" AND "+p.time(field, part.Start, part.End))
	}
	query := "WITH source AS (" + strings.Join(input, " UNION ALL ") + ") " +
		"SELECT DISTINCT x.server_id::text AS server_id,x.uid,account.name AS username,(x.uid=0 OR x.uid>=1000) AS default_selected FROM source x" +
		identityJoin("x", "x.hour") + " ORDER BY server_id,uid,username"
	return s.readPage(ctx, query, p, q, coverage)
}

func (s *Store) QueryDetails(ctx context.Context, kind string, q Selection, now time.Time) (Results, error) {
	var columns, joins, table, metric string
	switch kind {
	case "network":
		table, metric = networkTable, "network"
		columns = `x.timestamp,x.family,x.protocol,host(x.laddr) AS laddr,host(x.raddr) AS raddr,x.lport,x.rport,x.domain,x.netns::text AS netns,
		x.send_bytes::text AS send_bytes,x.recv_bytes::text AS recv_bytes,x.send_ops::text AS send_ops,x.recv_ops::text AS recv_ops,
		(x.send_ops::numeric+x.recv_ops)::text AS events,x.pid,x.ppid,x.gppid`
		for _, relation := range []struct{ alias, fk, output string }{{"e", "exe_id", "program"}, {"pe", "pexe_id", "parent"}, {"ge", "gpexe_id", "grandparent"}} {
			joins += " LEFT JOIN executables " + relation.alias + " ON " + relation.alias + ".id=x." + relation.fk
			columns += ", CASE WHEN " + relation.alias + ".id IS NOT NULL THEN to_jsonb(" + relation.alias + ")-'id' END AS " + relation.output
		}
	case "gpu":
		table, metric = gpuProcTable, "gpu"
		columns = `x.timestamp,x.gpu_id::text AS gpu_id,x.pid,x.process_start_time,x.memory_used::text AS memory_used_bytes,
		x.sm_utilization,x.memory_utilization,x.encoder_utilization,x.decoder_utilization,
		CASE WHEN e.id IS NOT NULL THEN to_jsonb(e)-'id' END AS program`
		joins = " LEFT JOIN executables e ON e.id=x.exe_id"
	case "cpu":
		table, metric = cpuProcTable, "cpu"
		columns = `x.timestamp,x.pid,x.process_start_time,x.observed_seconds,x.cpu_user::text AS user_ns,x.cpu_system::text AS system_ns,
		x.thread_count_max,x.memory_sample_time,x.memory_pss::text AS memory_pss_bytes,x.swap_pss::text AS swap_pss_bytes,
		CASE WHEN e.id IS NOT NULL THEN to_jsonb(e)-'id' END AS program`
		joins = " LEFT JOIN executables e ON e.id=x.exe_id"
	default:
		return Results{}, errors.New("unknown details metric")
	}
	parts, coverage := buckets(splitRange(q.Start, q.End, s.location, true), retentionFor(s.config, metric), now, s.location)
	if len(parts) == 0 {
		return Results{Rows: []json.RawMessage{}, Coverage: coverage}, nil
	}
	p := parameters{}
	var intervals []string
	for _, part := range parts {
		intervals = append(intervals, "("+p.time("x.timestamp", part.Start, part.End)+")")
	}
	filter := p.scope("x.server_id", q.Servers) + " AND (" + strings.Join(intervals, " OR ") + ") AND " + userFilter(&p, q, "x")
	if kind == "network" {
		if q.IP.IsValid() {
			ip := q.IP.Unmap()
			filter += " AND (x.raddr=" + p.add(ip, "inet")
			if ip.Is4() {
				filter += " OR x.raddr=" + p.add(netip.AddrFrom16(ip.As16()), "inet")
			}
			filter += ")"
		}
		if q.Scope != "all" {
			var scope int16 = 1
			if q.Scope == "reserved" {
				scope = 2
			}
			filter += " AND icps_ip_scope(x.raddr)=" + p.add(scope, "smallint")
		}
	}
	if q.GPUID != 0 && kind == "gpu" {
		filter += " AND x.gpu_id=" + p.add(q.GPUID, "bigint")
	}
	joins += identityJoin("x", "x.timestamp")
	query := fmt.Sprintf("SELECT x.server_id::text AS server_id,x.uid,account.name AS username,%s FROM %s x%s WHERE %s ORDER BY x.timestamp DESC,x.server_id,x.uid,x.pid,x.tableoid,x.ctid", columns, table, joins, filter)
	return s.readPage(ctx, query, p, q, coverage)
}

func (s *Store) CurrentDisk(ctx context.Context, q Selection, now time.Time) (Results, error) {
	p := parameters{}
	filter := p.scope("x.server_id", q.Servers)
	if q.Username == "" {
		filter += " AND " + userFilter(&p, q, "x")
	}
	if cutoff := detailCutoff(now, s.location, s.config.Disk.DetailDays); !cutoff.IsZero() {
		filter += " AND x.timestamp >= " + p.add(cutoff, "timestamptz")
	}
	latest := `SELECT DISTINCT ON (x.server_id,x.uid) x.server_id::text AS server_id,x.uid,account.name AS username,x.timestamp,x.home_path,x.used_bytes::text AS used_bytes
	    FROM disk_home_samples x` + identityJoin("x", "x.timestamp") + " WHERE " + filter + " ORDER BY x.server_id,x.uid,x.timestamp DESC"
	query := "SELECT * FROM (" + latest + ") current_home"
	if q.Username != "" {
		query += " WHERE current_home.username=" + p.add(q.Username, "text")
	}
	return s.readPage(ctx, query+" ORDER BY server_id,uid", p, q, nil)
}
