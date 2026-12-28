package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

func storeAgentAlerts(ctx context.Context, tx pgx.Tx, id int64, items []*protocol.AgentAlert, now time.Time) error {
	for _, item := range items {
		severity := alert.Severity(item.GetComponent(), alert.Code(item.GetCode()))
		if severity == "" {
			continue
		}
		occurredAt, timeErr := sampleTime(item.GetOccurredAtNs(), now)
		if timeErr != nil {
			continue
		}
		record := notification{Source: "agent", ServerID: &id, Component: item.Component,
			Code: item.Code, Severity: severity, OccurredAt: occurredAt, OccurrenceID: item.GetOccurrenceId()}
		if err := storeNotification(ctx, tx, record, now); err != nil {
			return err
		}
	}
	return nil
}
