package store

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

type aggregate struct {
	table       string
	minuteTable string
	keys        string
	sum         string
	min         string
	max         string
	value       string
	sql         string
}

func cols(s string) []string { return strings.Fields(s) }

func (a aggregate) columns() []string {
	result := cols(a.keys)
	for _, group := range []string{a.sum, a.min, a.max, a.value} {
		result = append(result, cols(group)...)
	}
	return result
}

func (a aggregate) collectSQL(sources map[string]string) string {
	sql := a.sql
	for name, replacement := range sources {
		sql = strings.ReplaceAll(sql, "@"+name+"@", replacement)
	}
	return sql
}

func (a aggregate) upsert(source string) string {
	var updates []string
	for _, c := range cols(a.sum) {
		updates = append(updates, fmt.Sprintf("%s=CASE WHEN either.%s IS NULL THEN EXCLUDED.%s WHEN EXCLUDED.%s IS NULL THEN either.%s ELSE either.%s+EXCLUDED.%s END", c, c, c, c, c, c, c))
	}
	for _, group := range []struct{ names, function string }{{a.min, "least"}, {a.max, "greatest"}} {
		for _, c := range cols(group.names) {
			updates = append(updates, fmt.Sprintf("%s=%s(either.%s, EXCLUDED.%s)", c, group.function, c, c))
		}
	}
	for _, c := range cols(a.value) {
		updates = append(updates, fmt.Sprintf("%s=CASE WHEN either.%s=EXCLUDED.%s THEN EXCLUDED.%s END", c, c, c, c))
	}
	columns := strings.Join(a.columns(), ",")
	return "INSERT INTO " + a.table + " AS either (" + columns + ") " + source + " ON CONFLICT (" +
		strings.Join(cols(a.keys), ",") + ") DO UPDATE SET " + strings.Join(updates, ",")
}

func (a aggregate) update(ctx context.Context, tx pgx.Tx, stage map[string]string, timezone string) error {
	query := a.upsert("SELECT " + strings.Join(a.columns(), ",") + " FROM (" + a.collectSQL(stage) + ") AS delta WHERE true")
	_, err := tx.Exec(ctx, query, timezone)
	if err != nil {
		return fmt.Errorf("update %s: %w", a.table, err)
	}
	return nil
}

var networkRollup = aggregate{
	table: "network_hourly",
	keys:  "server_id hour uid family address_scope",
	sum:   "send_bytes recv_bytes",
	sql: `SELECT server_id, date_trunc('hour', timestamp, $1) AS hour, uid,
	    icps_ip_family(family,raddr) AS family, icps_ip_scope(raddr) AS address_scope,
	    sum(send_bytes) AS send_bytes, sum(recv_bytes) AS recv_bytes
	    FROM @network_connections@ AS raw GROUP BY 1,2,3,4,5`,
}

// GPU scope is determined before applying UI filters. One input row per
// physical card/sample and PID is guaranteed by the agent and ingestion checks.
const gpuPreparation = `WITH known_processes AS (
	SELECT server_id,gpu_id,timestamp,count(memory_used) AS n
	FROM @gpu_process_samples@ AS raw GROUP BY 1,2,3
), by_user AS (
	SELECT server_id, gpu_id, timestamp, uid, count(*) AS processes,
	       sum(memory_used) AS memory_used, sum(sm_utilization) AS core,
	       sum(memory_utilization) AS bandwidth, sum(encoder_utilization) AS encoder,
	       sum(decoder_utilization) AS decoder,
	       bool_and(sm_utilization IS NOT NULL) AS core_known,
	       bool_and(memory_utilization IS NOT NULL) AS bandwidth_known
	FROM @gpu_process_samples@ AS raw WHERE memory_used > 0 GROUP BY 1,2,3,4
), shares AS (
	SELECT *, sum(processes) OVER per_sample AS total_processes, count(*) OVER per_sample AS users,
	       sum(memory_used) OVER per_sample AS total_memory, sum(core) OVER per_sample AS total_core,
	       sum(bandwidth) OVER per_sample AS total_bandwidth, bool_and(core_known) OVER per_sample AS all_core_known,
	       bool_and(bandwidth_known) OVER per_sample AS all_bandwidth_known
	FROM by_user WINDOW per_sample AS (PARTITION BY server_id,gpu_id,timestamp)
)`

var gpuUserRollup = aggregate{
	table:       "gpu_user_hourly",
	minuteTable: "gpu_user_minutes",
	keys:        "server_id hour gpu_id uid",
	sum:         "occupied_seconds memory_equivalent_seconds core_equivalent_seconds bandwidth_equivalent_seconds core_observed_seconds bandwidth_observed_seconds memory_used_integral encoder_utilization_integral decoder_utilization_integral",
	max:         "memory_used_max",
	sql: gpuPreparation + `
	SELECT server_id,date_trunc('hour', timestamp, $1) AS hour,gpu_id,uid,
	    sum(observed_seconds) AS occupied_seconds,
	    sum(observed_seconds * shares.memory_used / total_memory) AS memory_equivalent_seconds,
	    sum(observed_seconds * CASE WHEN users=1 THEN 1 WHEN NOT all_core_known THEN NULL
	             WHEN total_core=0 THEN processes/total_processes ELSE core/total_core END) AS core_equivalent_seconds,
	    sum(observed_seconds * CASE WHEN users=1 THEN 1 WHEN NOT all_bandwidth_known THEN NULL
	             WHEN total_bandwidth=0 THEN processes/total_processes ELSE bandwidth/total_bandwidth END) AS bandwidth_equivalent_seconds,
	    sum(observed_seconds) FILTER (WHERE users=1 OR all_core_known) AS core_observed_seconds,
	    sum(observed_seconds) FILTER (WHERE users=1 OR all_bandwidth_known) AS bandwidth_observed_seconds,
	    sum(observed_seconds * shares.memory_used) AS memory_used_integral, max(shares.memory_used) AS memory_used_max,
	    sum(observed_seconds * encoder) AS encoder_utilization_integral,
	    sum(observed_seconds * decoder) AS decoder_utilization_integral
	FROM shares JOIN @gpu_device_samples@ AS sample USING(server_id,gpu_id,timestamp)
	JOIN known_processes AS known USING(server_id,gpu_id,timestamp)
	WHERE sample.process_count=known.n
	GROUP BY 1,2,3,4`,
}

var gpuDeviceRollup = aggregate{
	table:       "gpu_device_hourly",
	minuteTable: "gpu_device_minutes",
	keys:        "server_id hour gpu_id",
	sum:         "observed_seconds occupied_seconds idle_seconds occupancy_observed_seconds gpu_utilization_integral gpu_utilization_seconds memory_utilization_integral memory_utilization_seconds memory_used_integral memory_used_seconds encoder_utilization_integral encoder_utilization_seconds decoder_utilization_integral decoder_utilization_seconds",
	max:         "memory_used_max",
	sql: `WITH process_state AS (
	    SELECT server_id,gpu_id,timestamp,
	           bool_or(memory_used>0) AS occupied,
	           count(*) FILTER (WHERE memory_used IS NOT NULL) AS known_count
	    FROM @gpu_process_samples@ AS raw GROUP BY 1,2,3
	), frames AS (
	    SELECT sample.*,
	        CASE WHEN p.occupied THEN true
	             WHEN sample.process_count=coalesce(p.known_count,0) THEN false END AS occupied
	    FROM @gpu_device_samples@ AS sample LEFT JOIN process_state p USING(server_id,gpu_id,timestamp)
	)
	SELECT server_id,date_trunc('hour',timestamp,$1) AS hour,gpu_id,
	    sum(observed_seconds) AS observed_seconds,
	    sum(CASE WHEN occupied THEN observed_seconds WHEN occupied IS NOT NULL THEN 0 END) AS occupied_seconds,
	    sum(CASE WHEN NOT occupied THEN observed_seconds WHEN occupied IS NOT NULL THEN 0 END) AS idle_seconds,
	    sum(observed_seconds) FILTER (WHERE occupied IS NOT NULL) AS occupancy_observed_seconds,
	    sum(observed_seconds*gpu_utilization) AS gpu_utilization_integral,
	    sum(observed_seconds) FILTER (WHERE gpu_utilization IS NOT NULL) AS gpu_utilization_seconds,
	    sum(observed_seconds*memory_utilization) AS memory_utilization_integral,
	    sum(observed_seconds) FILTER (WHERE memory_utilization IS NOT NULL) AS memory_utilization_seconds,
	    sum(observed_seconds*memory_used) AS memory_used_integral,
	    sum(observed_seconds) FILTER (WHERE memory_used IS NOT NULL) AS memory_used_seconds,
	    sum(observed_seconds*encoder_utilization) AS encoder_utilization_integral,
	    sum(observed_seconds) FILTER (WHERE encoder_utilization IS NOT NULL) AS encoder_utilization_seconds,
	    sum(observed_seconds*decoder_utilization) AS decoder_utilization_integral,
	    sum(observed_seconds) FILTER (WHERE decoder_utilization IS NOT NULL) AS decoder_utilization_seconds,
	    max(memory_used) AS memory_used_max FROM frames GROUP BY 1,2,3`,
}

var cpuHostRollup = aggregate{
	table: "cpu_memory_host_hourly",
	keys:  "server_id hour",
	sum:   "observed_seconds cpu_user cpu_system cpu_nice cpu_idle cpu_iowait cpu_irq cpu_softirq cpu_steal memory_observed_seconds memory_total_integral memory_used_integral swap_observed_seconds swap_total_integral swap_used_integral",
	max:   "memory_used_max swap_used_max",
	sql: `WITH components AS (
	    SELECT server_id, date_trunc('hour',timestamp,$1) AS hour, observed_seconds,
	         cpu_user,cpu_system,cpu_nice,cpu_idle,cpu_iowait,cpu_irq,cpu_softirq,cpu_steal,
	         NULL::double precision AS memory_observed_seconds,
	         NULL::bigint AS memory_total,NULL::bigint AS memory_used,
	         NULL::bigint AS swap_total,NULL::bigint AS swap_used
	    FROM @cpu_memory_host_samples@ AS cpu WHERE cpu_user IS NOT NULL
	    UNION ALL
	    SELECT server_id,date_trunc('hour',memory_sample_time,$1),NULL,
	        NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
	        memory_observed_seconds,memory_total,memory_total-memory_available,swap_total,swap_total-swap_free
	    FROM @cpu_memory_host_samples@ AS memory WHERE memory_sample_time IS NOT NULL
	)
	SELECT server_id,hour,sum(observed_seconds) AS observed_seconds,
	    sum(cpu_user) AS cpu_user,sum(cpu_system) AS cpu_system,sum(cpu_nice) AS cpu_nice,
	    sum(cpu_idle) AS cpu_idle,sum(cpu_iowait) AS cpu_iowait,sum(cpu_irq) AS cpu_irq,
	    sum(cpu_softirq) AS cpu_softirq,sum(cpu_steal) AS cpu_steal,
	    sum(memory_observed_seconds) FILTER (WHERE memory_used IS NOT NULL) AS memory_observed_seconds,
	    sum(memory_observed_seconds*memory_total) FILTER (WHERE memory_used IS NOT NULL) AS memory_total_integral,
	    sum(memory_observed_seconds*memory_used) AS memory_used_integral,max(memory_used) AS memory_used_max,
	    sum(memory_observed_seconds) FILTER (WHERE swap_used IS NOT NULL) AS swap_observed_seconds,
	    sum(memory_observed_seconds*swap_total) FILTER (WHERE swap_used IS NOT NULL) AS swap_total_integral,
	    sum(memory_observed_seconds*swap_used) AS swap_used_integral,max(swap_used) AS swap_used_max
	FROM components GROUP BY 1,2`,
}

var cpuUserRollup = aggregate{
	table:       "cpu_memory_user_hourly",
	minuteTable: "cpu_memory_user_minutes",
	keys:        "server_id hour uid",
	sum:         "cpu_user cpu_system memory_observed_seconds memory_pss_integral swap_observed_seconds swap_pss_integral",
	max:         "memory_pss_max swap_pss_max",
	sql: `WITH pss AS (
	    SELECT server_id,uid,memory_sample_time,
	           sum(memory_pss) AS memory_pss,sum(swap_pss) AS swap_pss,
	           max(memory_observed_seconds) AS memory_observed_seconds
	    FROM @cpu_memory_process_samples@ AS memory
	    WHERE memory_sample_time IS NOT NULL GROUP BY 1,2,3
	), components AS (
	    SELECT server_id,date_trunc('hour',timestamp,$1) AS hour,uid,cpu_user,cpu_system,
	        NULL::double precision AS memory_observed_seconds,NULL::numeric AS memory_pss,NULL::numeric AS swap_pss
	    FROM @cpu_memory_process_samples@ AS cpu WHERE cpu_user IS NOT NULL
	    UNION ALL
	    SELECT server_id,date_trunc('hour',memory_sample_time,$1),uid,NULL,NULL,
	        memory_observed_seconds,memory_pss,swap_pss FROM pss
	)
	SELECT server_id,hour,uid,sum(cpu_user) AS cpu_user,sum(cpu_system) AS cpu_system,
	    sum(memory_observed_seconds) FILTER (WHERE memory_pss IS NOT NULL) AS memory_observed_seconds,
	    sum(memory_observed_seconds*memory_pss) AS memory_pss_integral,max(memory_pss) AS memory_pss_max,
	    sum(memory_observed_seconds) FILTER (WHERE swap_pss IS NOT NULL) AS swap_observed_seconds,
	    sum(memory_observed_seconds*swap_pss) AS swap_pss_integral,max(swap_pss) AS swap_pss_max
	FROM components GROUP BY 1,2,3`,
}

var diskRollup = aggregate{
	table: "disk_home_hourly",
	keys:  "server_id hour uid",
	sum:   "sum_bytes sample_count",
	min:   "min_bytes",
	max:   "max_bytes",
	value: "home_path",
	sql: `SELECT server_id,date_trunc('hour',timestamp,$1) AS hour,uid,
	    sum(used_bytes) AS sum_bytes,count(*) AS sample_count,
	    min(used_bytes) AS min_bytes,max(used_bytes) AS max_bytes,
	    CASE WHEN count(DISTINCT home_path)=1 THEN min(home_path) END AS home_path FROM @disk_home_samples@ AS raw GROUP BY 1,2,3`,
}

var aggregates = []aggregate{networkRollup, gpuDeviceRollup, gpuUserRollup, cpuHostRollup, cpuUserRollup, diskRollup}
