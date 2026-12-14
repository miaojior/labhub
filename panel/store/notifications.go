package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type notification struct {
	Source, Component, Code, Severity string
	ServerID                          *int64
	FirstAt, LastAt                   time.Time
}

func notificationCutoff(now time.Time) time.Time { return now.Add(-30 * 24 * time.Hour) }

func storeNotification(ctx context.Context, tx pgx.Tx, item notification, now time.Time) error {
	cutoff := notificationCutoff(now)
	if item.LastAt.Before(cutoff) {
		return nil
	}
	_, err := tx.Exec(ctx, `INSERT INTO notifications(source,server_id,component,code,severity,first_at,last_at)
	    VALUES($1,$2,$3,$4,$5,$6,$7)
	    ON CONFLICT (source,server_id,component,code) DO UPDATE
	    SET severity=CASE WHEN EXCLUDED.last_at >= notifications.last_at THEN EXCLUDED.severity ELSE notifications.severity END,
	        first_at=CASE WHEN notifications.last_at < $8 THEN EXCLUDED.first_at ELSE LEAST(notifications.first_at,EXCLUDED.first_at) END,
	        last_at=GREATEST(notifications.last_at,EXCLUDED.last_at)
	    WHERE EXCLUDED.last_at>notifications.last_at OR EXCLUDED.first_at<notifications.first_at OR
	        (EXCLUDED.last_at=notifications.last_at AND EXCLUDED.severity<>notifications.severity)`,
		item.Source, item.ServerID, item.Component, item.Code, item.Severity, item.FirstAt, item.LastAt, cutoff)
	return err
}

func (s *Store) Notifications(ctx context.Context, q Selection, now time.Time) (Results, error) {
	p := parameters{}
	filter := "n.last_at >= " + p.add(notificationCutoff(now), "timestamptz") + " AND " + p.scope("n.server_id", q.Servers)
	query := `SELECT n.id::text AS id,n.source,n.server_id::text AS server_id,s.display_name,
	    n.component,n.code,n.severity,n.first_at,n.last_at
	    FROM notifications n LEFT JOIN servers s ON n.server_id=s.id WHERE ` + filter + " ORDER BY n.last_at DESC,n.id DESC"
	return s.readPage(ctx, query, p, q, nil)
}
