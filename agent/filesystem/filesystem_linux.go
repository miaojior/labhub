package filesystem

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

func Run(ctx context.Context, logger *slog.Logger, onMountError func(), emit func(time.Time, []Sample)) error {
	c := newCollector(statMount)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for ctx.Err() == nil {
		at := time.Now()
		mounts, err := readMounts()
		if err == nil {
			query, cancel := context.WithTimeout(ctx, 5*time.Second)
			samples := c.collect(query, mounts, at)
			cancel()
			if ctx.Err() == nil {
				var unavailable int
				for _, sample := range samples {
					if sample.Capacity == nil {
						unavailable++
					}
				}
				logger.Debug("filesystem snapshot collected", "mounts", len(samples), "unavailable", unavailable)
				emit(at, samples)
			}
		} else if ctx.Err() == nil {
			if onMountError != nil {
				onMountError()
			}
			logger.Warn("read filesystem mounts", "error", err)
		}
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
	return nil
}

func readMounts() ([]Mount, error) {
	raw, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	mounts, err := parseMounts(raw)
	if err != nil {
		return nil, fmt.Errorf("parse /proc/self/mountinfo: %w", err)
	}
	return mounts, nil
}

func statMount(mount Mount) *Capacity {
	var stat unix.Statfs_t
	if err := unix.Statfs(mount.Mountpoint, &stat); err != nil {
		return nil
	}
	size := stat.Frsize
	if size <= 0 {
		size = stat.Bsize
	}
	if size <= 0 {
		return nil
	}
	return capacity(stat.Blocks, stat.Bfree, stat.Bavail, uint64(size))
}
