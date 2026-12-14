// Package alert defines which Agent diagnostics can be displayed in the Panel.
package alert

type Code string

const (
	InotifyUnavailable Code = "inotify_unavailable"
	InotifyWatchLimit  Code = "inotify_watch_limit"
	InotifyIncomplete  Code = "inotify_incomplete"
	FileEventsLost     Code = "file_events_lost"
	HomeScanFailed     Code = "home_scan_failed"
	CollectorStopped   Code = "collector_stopped"
	AccountsReadFailed Code = "accounts_read_failed"
	MountsReadFailed   Code = "mounts_read_failed"
	ArchiveFailed      Code = "archive_failed"
	ReportFailed       Code = "report_failed"
	BatchDropped       Code = "batch_dropped"
)

// Severity returns an empty string for an unsupported component and code.
func Severity(component string, code Code) string {
	switch code {
	case InotifyUnavailable, InotifyWatchLimit, InotifyIncomplete, FileEventsLost, HomeScanFailed:
		if component == "disk" {
			return "warning"
		}
	case CollectorStopped:
		switch component {
		case "network", "gpu", "cpu_memory", "disk", "filesystems":
			return "error"
		}
	case AccountsReadFailed:
		if component == "accounts" {
			return "warning"
		}
	case MountsReadFailed:
		if component == "filesystems" {
			return "warning"
		}
	case ArchiveFailed:
		if component == "archive" {
			return "error"
		}
	case ReportFailed, BatchDropped:
		if component == "reporting" {
			return "warning"
		}
	}
	return ""
}
