package store

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"icps-labhub/protocol"
)

type filesystemMount struct {
	Mountpoint     string    `json:"mountpoint"`
	Source         *string   `json:"source"`
	Type           string    `json:"filesystem_type"`
	SampledAt      time.Time `json:"sampled_at"`
	TotalBytes     *string   `json:"total_bytes"`
	UsedBytes      *string   `json:"used_bytes"`
	AvailableBytes *string   `json:"available_bytes"`
	UsedPercent    *float64  `json:"used_percent"`
}

func storeFilesystems(ctx context.Context, tx pgx.Tx, serverID int64, snapshot *protocol.FilesystemSnapshot, now time.Time) error {
	if snapshot == nil {
		return nil
	}
	at, err := sampleTime(snapshot.TimeNs, now)
	if err != nil {
		return fmt.Errorf("filesystem snapshot: %w", err)
	}
	mounts := make([]filesystemMount, 0, len(snapshot.Mounts))
	paths := make(map[string]bool, len(snapshot.Mounts))
	for _, sample := range snapshot.Mounts {
		if sample == nil || sample.Mountpoint == "" || sample.FilesystemType == "" || paths[sample.Mountpoint] {
			return fmt.Errorf("filesystem snapshot has an invalid or duplicate mount")
		}
		paths[sample.Mountpoint] = true
		mount, err := filesystemMountFromSample(sample, now)
		if err != nil {
			return fmt.Errorf("filesystem mount %q: %w", sample.Mountpoint, err)
		}
		mounts = append(mounts, mount)
	}
	data, err := json.Marshal(mounts)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO server_filesystem_snapshots(server_id,sampled_at,filesystems) VALUES($1,$2,$3)
		ON CONFLICT(server_id) DO UPDATE SET sampled_at=EXCLUDED.sampled_at, filesystems=EXCLUDED.filesystems
		WHERE EXCLUDED.sampled_at > server_filesystem_snapshots.sampled_at`, serverID, at, data)
	return err
}

func filesystemMountFromSample(sample *protocol.FilesystemMount, now time.Time) (filesystemMount, error) {
	at, err := sampleTime(sample.TimeNs, now)
	if err != nil {
		return filesystemMount{}, err
	}
	mount := filesystemMount{Mountpoint: sample.Mountpoint, Type: sample.FilesystemType, SampledAt: at}
	if sample.Source != "" {
		mount.Source = &sample.Source
	}
	total, used, available := sample.TotalBytes, sample.UsedBytes, sample.AvailableBytes
	if total == nil && used == nil && available == nil {
		return mount, nil
	}
	if total == nil || used == nil || available == nil || *total == 0 || *used > *total || *available > *total-*used {
		return mount, fmt.Errorf("invalid filesystem capacity")
	}
	// Preserve the exact byte counts for clients whose JSON numbers are floats.
	totalText, usedText, availableText := strconv.FormatUint(*total, 10), strconv.FormatUint(*used, 10), strconv.FormatUint(*available, 10)
	percent := 100 * float64(*used) / float64(*total)
	mount.TotalBytes, mount.UsedBytes, mount.AvailableBytes = &totalText, &usedText, &availableText
	mount.UsedPercent = &percent
	return mount, nil
}
