package store

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"
)

// Only compact append-only sample partitions. User/device minutes must be
// calculated from the original observations before any detail is replaced.
type compaction struct {
	table, query, totals string
}

var cpuCompaction = compaction{cpuProcTable, `
 SELECT server_id, date_bin('5 minutes',timestamp,timestamptz '2000-01-01 UTC') AS bucket,
    uid,pid,process_start_time,exe_id,sum(observed_seconds),sum(cpu_user),sum(cpu_system),
    max(thread_count_max),max(memory_sample_time),sum(memory_observed_seconds),
    round(sum(memory_pss*memory_observed_seconds)/nullif(sum(memory_observed_seconds) FILTER (WHERE memory_pss IS NOT NULL),0)),
    round(sum(swap_pss*memory_observed_seconds)/nullif(sum(memory_observed_seconds) FILTER (WHERE swap_pss IS NOT NULL),0)),true
 FROM @cpu_memory_process_samples@ AS raw GROUP BY 1,2,3,4,5,6 ORDER BY 2`, "sum(cpu_user),sum(cpu_system)"}

var networkCompaction = compaction{networkTable, `
 SELECT server_id,date_trunc('minute',timestamp),uid,pid,ppid,gppid,exe_id,pexe_id,gpexe_id,
    family,protocol,laddr,raddr,lport,rport,netns,domain,
    sum(send_bytes),sum(recv_bytes),sum(send_ops),sum(recv_ops),true
 FROM @network_connections@ AS raw GROUP BY 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17 ORDER BY 2`,
	"sum(send_bytes),sum(recv_bytes),sum(send_ops),sum(recv_ops)"}

var deviceCompaction = compaction{deviceTable, `
 SELECT server_id,date_trunc('minute',timestamp),gpu_id,(array_agg(gpu_index ORDER BY timestamp DESC))[1],
    sum(observed_seconds),
    round(sum(memory_used*observed_seconds)/nullif(sum(observed_seconds) FILTER (WHERE memory_used IS NOT NULL),0)),
    round(sum(gpu_utilization*observed_seconds)/nullif(sum(observed_seconds) FILTER (WHERE gpu_utilization IS NOT NULL),0)),
    round(sum(memory_utilization*observed_seconds)/nullif(sum(observed_seconds) FILTER (WHERE memory_utilization IS NOT NULL),0)),
    round(sum(encoder_utilization*observed_seconds)/nullif(sum(observed_seconds) FILTER (WHERE encoder_utilization IS NOT NULL),0)),
    round(sum(decoder_utilization*observed_seconds)/nullif(sum(observed_seconds) FILTER (WHERE decoder_utilization IS NOT NULL),0)),
    (array_agg(process_count ORDER BY timestamp DESC))[1],true,max(timestamp),
    max(timestamp) FILTER (WHERE memory_used IS NOT NULL),
    (array_agg(memory_used ORDER BY timestamp DESC) FILTER (WHERE memory_used IS NOT NULL))[1]
 FROM @gpu_device_samples@ AS raw GROUP BY 1,2,3 ORDER BY 2`, "round(sum(observed_seconds)::numeric,2)"}

var gpuCompaction = compaction{gpuProcTable, `
 SELECT p.server_id,date_trunc('minute',p.timestamp),p.gpu_id,uid,pid,process_start_time,exe_id,
    round(sum(p.memory_used*d.observed_seconds)/nullif(sum(d.observed_seconds) FILTER (WHERE p.memory_used IS NOT NULL),0)),
    round(sum(p.sm_utilization*d.observed_seconds)/nullif(sum(d.observed_seconds) FILTER (WHERE p.sm_utilization IS NOT NULL),0)),
    round(sum(p.memory_utilization*d.observed_seconds)/nullif(sum(d.observed_seconds) FILTER (WHERE p.memory_utilization IS NOT NULL),0)),
    round(sum(p.encoder_utilization*d.observed_seconds)/nullif(sum(d.observed_seconds) FILTER (WHERE p.encoder_utilization IS NOT NULL),0)),
    round(sum(p.decoder_utilization*d.observed_seconds)/nullif(sum(d.observed_seconds) FILTER (WHERE p.decoder_utilization IS NOT NULL),0)),
    true,bool_or(p.timestamp=m.sampled_at),max(p.memory_used) FILTER (WHERE p.timestamp=m.sampled_at)
 FROM @gpu_process_samples@ AS p
 JOIN @gpu_device_samples@ AS d USING(server_id,gpu_id,timestamp)
 JOIN @merged@ AS m ON m.server_id=p.server_id AND m.gpu_id=p.gpu_id AND m.timestamp=date_trunc('minute',p.timestamp)
 GROUP BY 1,2,3,4,5,6,7 ORDER BY 2`, ""}

func (s *Store) CompactDetails(ctx context.Context, serverID int64, workers int) error {
	if workers < 1 || workers > int(s.pool.Config().MaxConns) {
		return fmt.Errorf("invalid compaction concurrency %d", workers)
	}
	if serverID <= 0 {
		return fmt.Errorf("invalid server ID %d", serverID)
	}
	suffix := "_s" + strconv.FormatInt(serverID, 10)
	rows, err := s.pool.Query(ctx, `SELECT DISTINCT right(partition_name,8) AS day FROM daily_partitions
        WHERE partition_name=table_name||$1||'_'||right(partition_name,8)
          AND table_name IN ('cpu_memory_process_samples','gpu_device_samples','network_connections')
        ORDER BY day`, suffix)
	if err != nil {
		return err
	}
	days, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	if len(days) == 0 {
		return fmt.Errorf("no partitions for server %d", serverID)
	}
	jobs, ctx := errgroup.WithContext(ctx)
	jobs.SetLimit(workers)
	for _, day := range days {
		if ctx.Err() != nil {
			break
		}
		jobs.Go(func() error {
			if _, err := time.Parse("20060102", day); err != nil {
				return err
			}
			for _, group := range [][]compaction{{cpuCompaction}, {deviceCompaction, gpuCompaction}, {networkCompaction}} {
				err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
					return s.compactDay(ctx, tx, suffix, day, group)
				})
				if err != nil {
					return fmt.Errorf("compact %s%s_%s: %w", group[0].table, suffix, day, err)
				}
			}
			slog.Info("compacted detail partitions", "server", serverID, "day", day)
			return nil
		})
	}
	return jobs.Wait()
}

func (s *Store) compactDay(ctx context.Context, tx pgx.Tx, suffix, day string, group []compaction) error {
	leaf := func(table string) string { return table + suffix + "_" + day }
	// Bound memory per sort for this maintenance transaction, not the service.
	if _, err := tx.Exec(ctx, `SET LOCAL work_mem='256MB'; SET LOCAL jit=off; SET LOCAL lock_timeout='40s'; SET LOCAL max_parallel_workers_per_gather=0`); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1), 11875402)", leaf(group[0].table)); err != nil {
		return err
	}
	sources := make(map[string]string)
	counts := make(map[string]int64)
	for _, c := range group {
		old := leaf(c.table)
		var count int64
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM "+old+" WHERE NOT bucketed").Scan(&count); err != nil {
			return err
		}
		counts[old] = count
		sources[c.table] = "(SELECT * FROM " + old + " WHERE NOT bucketed)"
	}
	if counts[leaf(group[0].table)] == 0 {
		return nil
	}
	var rollups []aggregate
	switch group[0].table {
	case cpuProcTable:
		rollups = []aggregate{cpuUserRollup}
	case deviceTable:
		rollups = []aggregate{gpuDeviceRollup, gpuUserRollup}
	}
	for _, a := range rollups {
		// Reuse the same per-frame attribution and concurrent PSS peak rules.
		source := strings.ReplaceAll(a.collectSQL(sources), "date_trunc('hour',", "date_trunc('minute',")
		selectRows := "SELECT " + strings.Join(a.columns(), ",") + " FROM (" + source + ") AS delta WHERE true"
		a.keys = strings.Replace(a.keys, " hour", " minute", 1)
		a.table = a.minuteTable
		if _, err := tx.Exec(ctx, a.upsert(selectRows), s.config.Timezone); err != nil {
			return fmt.Errorf("%s: %w", a.table, err)
		}
	}
	sources["merged"] = leaf(deviceTable) + "_new"
	for _, c := range group {
		old := leaf(c.table)
		staged := old + "_new"
		if _, err := tx.Exec(ctx, "CREATE TABLE "+staged+" (LIKE "+old+" INCLUDING ALL)"); err != nil {
			return err
		}
		query := aggregate{sql: c.query}.collectSQL(sources)
		result, err := tx.Exec(ctx, "INSERT INTO "+staged+query)
		if err != nil {
			return err
		}
		if result.RowsAffected() > counts[old] || (counts[old] > 0 && result.RowsAffected() == 0) {
			return fmt.Errorf("unexpected row count for %s", old)
		}
		if c.totals != "" {
			var match bool
			check := "SELECT (SELECT ROW(" + c.totals + ") FROM " + old + " WHERE NOT bucketed) IS NOT DISTINCT FROM (SELECT ROW(" + c.totals + ") FROM " + staged + ")"
			if err := tx.QueryRow(ctx, check).Scan(&match); err != nil {
				return err
			}
			if !match {
				return fmt.Errorf("totals differ for %s", old)
			}
		}
		if _, err := tx.Exec(ctx, "ANALYZE "+staged); err != nil {
			return err
		}
		slog.Info("validated detail rows", "table", old, "raw", counts[old], "merged", result.RowsAffected())
	}
	// Let the normal writer continue during aggregation. Serialize just the
	// replacement, copying even batches that arrived while building the tables.
	if _, err := tx.Exec(ctx, partitionWriteLockSQL); err != nil {
		return err
	}
	for _, c := range group {
		old := leaf(c.table)
		staged := old + "_new"
		parent := c.table + suffix
		var count int64
		var bound string
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM "+old+" WHERE NOT bucketed").Scan(&count); err != nil {
			return err
		}
		if count != counts[old] {
			return fmt.Errorf("legacy samples still arriving for %s", old)
		}
		if err := tx.QueryRow(ctx, "SELECT pg_get_expr(relpartbound,oid) FROM pg_class WHERE oid=$1::regclass", old).Scan(&bound); err != nil {
			return err
		}
		copyCurrent := "INSERT INTO " + staged + " SELECT * FROM " + old + " WHERE bucketed"
		if c.table == cpuProcTable {
			// A rolling upgrade can split one five-minute process window.
			// Merge its two parts without adding either to user totals again.
			current := "SELECT * FROM " + old + " WHERE bucketed"
			copyCurrent = "WITH current_rows AS (" + current + "), overlap AS (DELETE FROM " + staged +
				" WHERE timestamp IN (SELECT timestamp FROM current_rows) RETURNING *) INSERT INTO " + staged +
				strings.Replace(c.query, "@cpu_memory_process_samples@", "(SELECT * FROM overlap UNION ALL SELECT * FROM current_rows)", 1)
		}
		for _, stmt := range []string{
			copyCurrent,
			"ALTER TABLE " + parent + " DETACH PARTITION " + old,
			"DROP TABLE " + old,
			"ALTER TABLE " + staged + " RENAME TO " + old,
			"ALTER TABLE " + parent + " ATTACH PARTITION " + old + " " + bound,
		} {
			if _, err := tx.Exec(ctx, stmt); err != nil {
				return err
			}
		}
	}
	return nil
}
