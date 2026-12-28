package store

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"icps-labhub/panel/config"
)

const partitionWriteLockSQL = "SELECT pg_advisory_xact_lock(11875401)"

type table struct {
	name       string
	dateColumn string
	daily      bool
	days       int
}

func (s *Store) tables() []table {
	c := s.config
	return []table{
		{"network_connections", "timestamp", true, c.Network.DetailDays},
		{"gpu_device_samples", "timestamp", true, c.GPU.DetailDays},
		{"gpu_process_samples", "timestamp", true, c.GPU.DetailDays},
		{"cpu_memory_host_samples", "timestamp", true, c.CPU.DetailDays},
		{"cpu_memory_process_samples", "timestamp", true, c.CPU.DetailDays},
		{"disk_home_samples", "timestamp", false, c.Disk.DetailDays},
		{"network_hourly", "hour", false, c.Network.HourlyDays},
		{"gpu_device_hourly", "hour", false, c.GPU.HourlyDays},
		{"gpu_user_hourly", "hour", false, c.GPU.HourlyDays},
		{"cpu_memory_host_hourly", "hour", false, c.CPU.HourlyDays},
		{"cpu_memory_user_hourly", "hour", false, c.CPU.HourlyDays},
		{"disk_home_hourly", "hour", false, c.Disk.HourlyDays},
	}
}

func beginningOfDay(now time.Time, loc *time.Location) time.Time {
	y, m, d := now.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, loc)
}

func (s *Store) ensurePartitions(ctx context.Context, tx pgx.Tx, id int64, now time.Time, byTable map[string]map[time.Time]bool) error {
	day := beginningOfDay(now, s.location)
	cutoff := func(keep int) time.Time { return day.AddDate(0, 0, -keep) }
	for _, t := range s.tables() {
		server := t.name + "_s" + strconv.FormatInt(id, 10)
		stmt := fmt.Sprintf("CREATE TABLE %s PARTITION OF %s FOR VALUES IN (%d)", server, t.name, id)
		if t.daily {
			stmt += " PARTITION BY RANGE(timestamp)"
		}
		if err := createPartition(ctx, tx, server, stmt); err != nil {
			return err
		}
		if !t.daily {
			continue
		}
		days := byTable[t.name]
		if days == nil {
			days = make(map[time.Time]bool)
		}
		days[day] = true
		days[day.AddDate(0, 0, 1)] = true
		for date := range days {
			next := date.AddDate(0, 0, 1)
			if t.days != 0 && !next.After(cutoff(t.days)) {
				return fmt.Errorf("%s batch timestamp %s predates raw retention", t.name, date.Format(time.DateOnly))
			}
			leaf := server + "_" + date.Format("20060102")
			stmt := fmt.Sprintf("CREATE TABLE %s PARTITION OF %s FOR VALUES FROM ('%s') TO ('%s')",
				leaf, server, date.Format(time.RFC3339), next.Format(time.RFC3339))
			if err := createPartition(ctx, tx, leaf, stmt); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "INSERT INTO daily_partitions VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", t.name, leaf, next)
			if err != nil {
				return err
			}
		}
	}
	return nil
}

func createPartition(ctx context.Context, tx pgx.Tx, relation, statement string) error {
	var exists bool
	if err := tx.QueryRow(ctx, "SELECT to_regclass($1) IS NOT NULL", relation).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	_, err := tx.Exec(ctx, statement)
	return err
}

func (s *Store) Maintain(ctx context.Context, now time.Time) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Serialize partition DDL with registration and batch writers to keep PostgreSQL lock order consistent.
		if _, err := tx.Exec(ctx, partitionWriteLockSQL); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, "SELECT id FROM servers WHERE last_seen >= $1 ORDER BY id", now.AddDate(0, 0, -1))
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := s.ensurePartitions(ctx, tx, id, now, nil); err != nil {
				return err
			}
		}
		for _, t := range s.tables() {
			if t.days == 0 {
				continue
			}
			cutoff := beginningOfDay(now, s.location).AddDate(0, 0, -t.days)
			if t.daily {
				rows, err = tx.Query(ctx, "DELETE FROM daily_partitions WHERE table_name=$1 AND end_at <= $2 RETURNING partition_name", t.name, cutoff)
				if err != nil {
					return err
				}
				names, err := pgx.CollectRows(rows, pgx.RowTo[string])
				if err != nil {
					return err
				}
				for _, name := range names {
					if _, err := tx.Exec(ctx, "DROP TABLE "+pgx.Identifier{name}.Sanitize()); err != nil {
						return err
					}
				}
				continue
			}
			if _, err := tx.Exec(ctx, "DELETE FROM "+t.name+" WHERE "+t.dateColumn+" < $1", cutoff); err != nil {
				return err
			}
		}
		for _, rollup := range []aggregate{gpuDeviceRollup, gpuUserRollup, cpuUserRollup} {
			days := s.config.GPU.DetailDays
			if rollup.minuteTable == cpuUserRollup.minuteTable {
				days = s.config.CPU.DetailDays
			}
			if days > 0 {
				if _, err := tx.Exec(ctx, "DELETE FROM "+rollup.minuteTable+" WHERE minute < $1", detailCutoff(now, s.location, days)); err != nil {
					return err
				}
			}
		}
		// Program rows are retained while any source may still reference them.
		// Orphan reclamation is deferred until reference checks can be run without wide scans.
		_, err = tx.Exec(ctx, "DELETE FROM notifications WHERE occurred_at < $1", notificationCutoff(now))
		return err
	})
}

func retentionFor(c config.Config, metric string) config.Retention {
	switch metric {
	case "network":
		return c.Network
	case "gpu":
		return c.GPU
	case "cpu", "memory":
		return c.CPU
	default:
		return c.Disk
	}
}
