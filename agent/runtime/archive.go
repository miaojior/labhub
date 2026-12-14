package runtime

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"google.golang.org/protobuf/proto"
	_ "modernc.org/sqlite"

	"icps-labhub/agent/config"
	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

func openArchive(ctx context.Context, cfg config.LocalStorage) (*sql.DB, error) {
	path, err := filepath.Abs(cfg.Path)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		return nil, errors.Join(err, closeErr)
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("archive must be a regular file accessible only to its owner")
	}
	dsn := url.URL{Scheme: "file", Path: path, RawQuery: "_pragma=busy_timeout(5000)"}
	database, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	database.SetMaxOpenConns(1)
	_, err = database.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS telemetry_archive(
		recorded_at_ns INTEGER NOT NULL,
		batch BLOB NOT NULL
	)`)
	if err != nil {
		database.Close()
		return nil, err
	}
	return database, nil
}

func writeArchive(ctx context.Context, database *sql.DB, batch *protocol.Batch) error {
	data, err := proto.Marshal(batch)
	if err != nil {
		return err
	}
	// A single SQLite statement is an atomic transaction for the whole batch.
	_, err = database.ExecContext(ctx, "INSERT INTO telemetry_archive(recorded_at_ns,batch) VALUES(?,?)", batch.SentAtNs, data)
	return err
}

func pruneArchive(ctx context.Context, database *sql.DB, now time.Time, days int) error {
	if days == 0 {
		return nil
	}
	y, m, d := now.Date()
	cutoff := time.Date(y, m, d, 0, 0, 0, 0, now.Location()).AddDate(0, 0, -days)
	_, err := database.ExecContext(ctx, "DELETE FROM telemetry_archive WHERE recorded_at_ns<?", cutoff.UnixNano())
	return err
}

func archiveBatches(ctx context.Context, cfg config.Config, loc *time.Location, batches <-chan *protocol.Batch, alerts *alertBuffer, logger *slog.Logger) {
	database, err := openArchive(ctx, cfg.LocalStorage)
	if err != nil {
		alerts.add("archive", alert.ArchiveFailed)
		logger.Error("open local archive", "error", err)
		return
	}
	defer database.Close()
	ticker := time.NewTicker(cfg.LocalStorage.CleanupInterval.Value())
	defer ticker.Stop()
	cleanup := func() {
		if err := pruneArchive(ctx, database, time.Now().In(loc), cfg.LocalStorage.RetentionDays); err != nil && ctx.Err() == nil {
			alerts.add("archive", alert.ArchiveFailed)
			logger.Error("clean local archive", "error", err)
		}
	}
	cleanup()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			cleanup()
		case batch := <-batches:
			if err := writeArchive(ctx, database, batch); err != nil && ctx.Err() == nil {
				alerts.add("archive", alert.ArchiveFailed)
				logger.Error("write local archive", "error", err)
			}
		}
	}
}
