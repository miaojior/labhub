package store

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"icps-labhub/panel/config"
	"icps-labhub/protocol"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Store struct {
	pool     *pgxpool.Pool
	config   config.Config
	location *time.Location
}

var ErrUnknownServer = errors.New("agent has not registered")

func Open(ctx context.Context, cfg config.Config) (*Store, error) {
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		return nil, err
	}
	poolConfig, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, errors.New("invalid PostgreSQL connection configuration")
	}
	poolConfig.MaxConns = cfg.MaxConnections
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, err
	}
	s := &Store{pool: pool, config: cfg, location: loc}
	if err := s.migrate(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("apply PostgreSQL migrations: %w", err)
	}
	return s, nil
}

func (s *Store) Close() { s.pool.Close() }

func (s *Store) migrate(ctx context.Context) error {
	files, err := migrations.ReadDir("migrations")
	if err != nil {
		return err
	}
	var appliedMigrations []string
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(11875400)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		    version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
			return err
		}
		for _, file := range files {
			name := file.Name()
			var applied bool
			if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version=$1)", name).Scan(&applied); err != nil {
				return err
			}
			if applied {
				continue
			}
			body, err := migrations.ReadFile("migrations/" + name)
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, string(body)); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			if _, err = tx.Exec(ctx, "INSERT INTO schema_migrations(version) VALUES($1)", name); err != nil {
				return err
			}
			appliedMigrations = append(appliedMigrations, name)
		}
		for _, rollup := range aggregates {
			query := "SELECT " + strings.Join(rollup.columns(), ",") + " FROM " + rollup.table + " LIMIT 0"
			if _, err := tx.Exec(ctx, query); err != nil {
				return fmt.Errorf("validate aggregate table %s: %w", rollup.table, err)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	slog.Info("PostgreSQL migrations verified", "applied", appliedMigrations, "latest", files[len(files)-1].Name())
	return nil
}

func (s *Store) Register(ctx context.Context, identity *protocol.Identity, now time.Time) (int64, error) {
	var id int64
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, partitionWriteLockSQL); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `INSERT INTO servers(uuid,display_name,last_seen) VALUES($1,$2,$3)
			ON CONFLICT(uuid) DO UPDATE SET display_name=EXCLUDED.display_name, last_seen=EXCLUDED.last_seen
			RETURNING id`, identity.Uuid, identity.DisplayName, now).Scan(&id)
		if err != nil {
			return err
		}
		return s.ensurePartitions(ctx, tx, id, now, nil)
	})
	return id, err
}

func instant(ns int64) time.Time { return time.Unix(0, ns).UTC() }

func startOfHour(t time.Time, loc *time.Location) time.Time {
	t = t.In(loc)
	return t.Add(-time.Duration(t.Minute())*time.Minute - time.Duration(t.Second())*time.Second - time.Duration(t.Nanosecond()))
}

type sourceRange struct {
	Start, End time.Time
	Hourly     bool
}

func splitRange(start, end time.Time, loc *time.Location, rawOnly bool) []sourceRange {
	if !end.After(start) {
		return nil
	}
	if rawOnly {
		return []sourceRange{{Start: start, End: end}}
	}
	first := startOfHour(start, loc)
	if !first.Equal(start) {
		first = first.Add(time.Hour)
	}
	last := startOfHour(end, loc)
	if !last.After(first) {
		return []sourceRange{{Start: start, End: end}}
	}
	var result []sourceRange
	if start.Before(first) {
		result = append(result, sourceRange{Start: start, End: first})
	}
	result = append(result, sourceRange{Start: first, End: last, Hourly: true})
	if last.Before(end) {
		result = append(result, sourceRange{Start: last, End: end})
	}
	return result
}

func nonnegative(n uint64) (int64, error) {
	if n > math.MaxInt64 {
		return 0, fmt.Errorf("counter exceeds PostgreSQL BIGINT")
	}
	return int64(n), nil
}

func sampleTime(ns int64, now time.Time) (time.Time, error) {
	t := instant(ns)
	if ns <= 0 || t.After(now.Add(24*time.Hour)) {
		return time.Time{}, errors.New("invalid sample timestamp")
	}
	return t, nil
}
