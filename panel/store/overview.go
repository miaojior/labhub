package store

import (
	"context"
	_ "embed"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

//go:embed overview.sql
var overviewSQL string

func (s *Store) Overview(ctx context.Context, now time.Time) (Results, error) {
	var result Results
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		// Compiling the partitioned snapshot query costs more than executing it.
		if _, err := tx.Exec(ctx, "SET LOCAL jit = off"); err != nil {
			return fmt.Errorf("disable JIT for overview: %w", err)
		}
		var err error
		result, err = readRows(ctx, tx, overviewSQL, now.Add(-s.config.OnlineTimeout.Value()), now, now.Truncate(time.Minute))
		return err
	})
	return result, err
}
