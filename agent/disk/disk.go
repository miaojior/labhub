// Package disk collects allocated disk space under Linux user home directories.
package disk

import (
	"time"

	"icps-labhub/internal/alert"
)

type Account struct {
	UID      uint32
	HomePath string
}

type Sample struct {
	Timestamp time.Time
	UID       uint32
	HomePath  string
	UsedBytes int64
}

type Config struct {
	IndexPath           string        // SQLite index location.
	SnapshotInterval    time.Duration // Retained for older configurations.
	DebounceInterval    time.Duration // Retained for older configurations.
	IncrementalInterval time.Duration // Zero uses one hour.
	FullInterval        time.Duration // Zero uses seven days.
	Nice                *int          // Nil uses 19.
	IOIdle              *bool         // Nil uses the idle I/O class.
	Logf                func(string, ...any)
	Infof               func(string, ...any)
	ReportIssue         func(alert.Code)
}

func (cfg Config) reportIssue(code alert.Code) {
	if cfg.ReportIssue != nil {
		cfg.ReportIssue(code)
	}
}
