package runtime

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"icps-labhub/agent/config"
	"icps-labhub/protocol"
)

func TestArchivePrunesOldBatchesWithoutRewritingRecentData(t *testing.T) {
	ctx := context.Background()
	database, err := openArchive(ctx, config.LocalStorage{Enabled: true, Path: filepath.Join(t.TempDir(), "history.db"), RetentionDays: 90})
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	now := time.Date(2026, 12, 2, 14, 0, 0, 0, time.FixedZone("CST", 8*3600))
	old := &protocol.Batch{SentAtNs: now.AddDate(0, 0, -91).UnixNano()}
	recent := &protocol.Batch{SentAtNs: now.AddDate(0, 0, -89).UnixNano()}
	if err := writeArchive(ctx, database, old); err != nil {
		t.Fatal(err)
	}
	if err := writeArchive(ctx, database, recent); err != nil {
		t.Fatal(err)
	}
	if err := pruneArchive(ctx, database, now, 90); err != nil {
		t.Fatal(err)
	}
	var count int
	var date int64
	if err := database.QueryRowContext(ctx, "SELECT count(*),max(recorded_at_ns) FROM telemetry_archive").Scan(&count, &date); err != nil {
		t.Fatal(err)
	}
	if count != 1 || date != recent.SentAtNs {
		t.Fatalf("count/date %d/%d, want 1/%d", count, date, recent.SentAtNs)
	}
}
