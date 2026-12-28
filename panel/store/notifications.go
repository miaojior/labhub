package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

type notification struct {
	Source, Component, Code, Severity string
	OccurrenceID                      string
	ServerID                          *int64
	OccurredAt                        time.Time
}

func notificationCutoff(now time.Time) time.Time { return now.Add(-30 * 24 * time.Hour) }

func storeNotification(ctx context.Context, tx pgx.Tx, item notification, now time.Time) error {
	cutoff := notificationCutoff(now)
	if item.OccurredAt.Before(cutoff) {
		return nil
	}
	if item.OccurrenceID == "" {
		server := "<nil>"
		if item.ServerID != nil {
			server = strconv.FormatInt(*item.ServerID, 10)
		}
		identity := fmt.Sprintf("%s\x00%s\x00%s\x00%s\x00%d", item.Source, server, item.Component, item.Code, item.OccurredAt.UnixNano())
		digest := sha256.Sum256([]byte(identity))
		item.OccurrenceID = "legacy-" + hex.EncodeToString(digest[:])
	}
	_, err := tx.Exec(ctx, `INSERT INTO notifications(occurrence_id,source,server_id,component,code,severity,occurred_at)
	    VALUES($1,$2,$3,$4,$5,$6,$7)
	    ON CONFLICT (occurrence_id) DO NOTHING`,
		item.OccurrenceID, item.Source, item.ServerID, item.Component, item.Code, item.Severity, item.OccurredAt)
	return err
}

func (s *Store) Notifications(ctx context.Context, q Selection, now time.Time) (Results, error) {
	p := parameters{}
	filter := "n.occurred_at >= " + p.add(notificationCutoff(now), "timestamptz") + " AND " + p.scope("n.server_id", q.Servers)
	query := `SELECT n.id::text AS id,n.source,n.server_id::text AS server_id,s.display_name,
	    n.component,n.code,n.severity,n.occurred_at
	    FROM notifications n LEFT JOIN servers s ON n.server_id=s.id WHERE ` + filter + " ORDER BY n.occurred_at DESC,n.id DESC"
	return s.readPage(ctx, query, p, q, nil)
}
