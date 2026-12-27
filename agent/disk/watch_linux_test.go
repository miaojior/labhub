package disk

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"icps-labhub/internal/alert"
)

func testDiskCollector(t *testing.T) *collector {
	t.Helper()
	index, err := openPersistentIndex(filepath.Join(t.TempDir(), "index.sqlite"))
	must(t, err)
	t.Cleanup(func() { must(t, index.Close()) })
	w := startWatcher(t.Logf, nil, nil)
	t.Cleanup(w.close)
	if w.unavailable() {
		t.Fatal("inotify unavailable")
	}
	return &collector{ctx: t.Context(), watcher: w, index: index, cfg: Config{Logf: t.Logf, Infof: t.Logf}}
}

func calibrate(t *testing.T, c *collector, home string) int64 {
	t.Helper()
	total, deficit, err := c.scanHome(home, nil, true)
	must(t, err)
	if deficit {
		t.Fatal("incomplete watch coverage")
	}
	return total
}

func TestIncrementalMissingParent(t *testing.T) {
	for _, operation := range []string{"deleted", "moved", "parent-event-first"} {
		t.Run(operation, func(t *testing.T) {
			c := testDiskCollector(t)
			home := t.TempDir()
			parent := filepath.Join(home, "run")
			old := filepath.Join(parent, "checkpoint")
			nested := filepath.Join(old, "snapshots")
			sibling := old + "-keep"
			later := filepath.Join(home, "z")
			must(t, os.MkdirAll(nested, 0700))
			must(t, os.Mkdir(sibling, 0700))
			must(t, os.WriteFile(filepath.Join(nested, "data"), make([]byte, 8192), 0600))
			calibrate(t, c, home)

			if operation == "moved" {
				must(t, os.Rename(old, filepath.Join(t.TempDir(), "elsewhere")))
			} else {
				must(t, os.RemoveAll(old))
			}
			must(t, os.WriteFile(later, make([]byte, 16384), 0600))
			paths := []string{"run/checkpoint/snapshots/data", "run/checkpoint/metadata", "z"}
			if operation == "parent-event-first" {
				paths = append(paths, "run/checkpoint")
			}
			total, deficit, err := c.scanHome(home, paths, false)
			must(t, err)
			if want := allocated(t, home, parent, sibling, later); deficit || total != want {
				t.Fatalf("incremental total=%d, want %d, deficit=%t", total, want, deficit)
			}
			var rows int
			must(t, c.index.db.QueryRow("SELECT COUNT(*) FROM entries WHERE home=?", []byte(home)).Scan(&rows))
			watches, _, loss := c.watcher.state()
			if rows != 4 || watches != 3 || loss != "" {
				t.Fatalf("index rows=%d watches=%d loss=%q", rows, watches, loss)
			}
		})
	}
}

func TestIncrementalDoesNotFollowReplacedParent(t *testing.T) {
	c := testDiskCollector(t)
	home := t.TempDir()
	calibrate(t, c, home)
	must(t, os.Symlink(t.TempDir(), filepath.Join(home, "link")))
	_, _, err := c.scanHome(home, []string{"link/file"}, false)
	if !errors.Is(err, unix.ENOTDIR) && !errors.Is(err, unix.ELOOP) {
		t.Fatalf("expected an unsafe parent error, got %v", err)
	}
}

func TestCalibrationKeepsLiveWatches(t *testing.T) {
	home := t.TempDir()
	c := testDiskCollector(t)
	dirs := 3
	if os.Getenv("ICPS_DISK_WATCH_STRESS") == "1" {
		dirs = 35000
	}
	for i := range dirs {
		must(t, os.Mkdir(filepath.Join(home, strconv.Itoa(i)), 0700))
	}
	first := calibrate(t, c, home)
	fdInfo := fmt.Sprintf("/proc/self/fdinfo/%d", c.watcher.fd)
	before, err := os.ReadFile(fdInfo)
	must(t, err)
	if n := strings.Count(string(before), "inotify wd:"); n != dirs+1 {
		t.Fatalf("registered %d watches, want %d", n, dirs+1)
	}
	if second := calibrate(t, c, home); second != first {
		t.Fatalf("capacity changed from %d to %d", first, second)
	}
	after, err := os.ReadFile(fdInfo)
	must(t, err)
	_, window := c.watcher.drain()
	t.Logf("directories=%d window=%+v stats=%+v", dirs+1, window, c.watcher.stats)
	if window.firstLoss != "" || string(before) != string(after) {
		t.Fatal("calibrating a static tree discarded live watches or lost events")
	}
	c.watcher.discardHome(home)
	// Wait for the reader to process all removals. An immediate drain could
	// miss a queued overflow that has not reached the application yet.
	deadline := time.Now().Add(5 * time.Second)
	for {
		c.watcher.mu.Lock()
		window = c.watcher.window
		c.watcher.mu.Unlock()
		if window.firstLoss != "" || time.Now().After(deadline) {
			t.Fatalf("incomplete watch removal: %+v", window)
		}
		if window.ignored == dirs+1 {
			t.Logf("removed=%d ignored=%d kernel_overflows=%d", c.watcher.stats.removed, window.ignored, window.kernelOverflows)
			break
		}
		time.Sleep(time.Millisecond)
	}
}

func TestCalibrationFailureKeepsValidWatchesForRetry(t *testing.T) {
	home := t.TempDir()
	c := testDiskCollector(t)
	c.accounts = func(context.Context) ([]Account, error) { return []Account{{UID: 1000, HomePath: home}}, nil }
	c.homes = make(map[string]*homeState)
	samples := 0
	c.emit = func(rows []Sample) { samples += len(rows) }
	c.runRound("startup")
	_, err := c.index.db.Exec("CREATE TRIGGER reject_scan BEFORE INSERT ON entries BEGIN SELECT RAISE(FAIL,'test failure'); END")
	must(t, err)
	c.runRound("scheduled")
	if samples != 1 || c.watcher.stats.removed != 0 || !c.homes[home].needsFull {
		t.Fatal("failed transaction must retain the watch, suppress samples and schedule a retry")
	}
	_, err = c.index.db.Exec("DROP TRIGGER reject_scan")
	must(t, err)
	c.runRound("incremental")
	if samples != 2 || c.homes[home].needsFull || c.watcher.stats.reused != 2 {
		t.Fatal("retry did not reuse the existing watch and recover")
	}
}

func TestPendingLimitAllowsDuplicateAndIgnoredEvents(t *testing.T) {
	root := watchTarget{home: "/home/test", path: "."}
	w := &watcher{byWD: map[int]map[watchTarget]struct{}{1: {root: {}}}, pending: make(map[watchTarget]scanMode), logf: t.Logf}
	for i := range maxPendingPaths {
		w.record(1, unix.IN_MODIFY, strconv.Itoa(i))
	}
	w.record(1, unix.IN_MODIFY, "1")
	w.record(2, unix.IN_IGNORED, "")
	if w.window.firstLoss != "" || len(w.pending) != maxPendingPaths {
		t.Fatal("existing paths and unrelated removals should not exceed the budget")
	}
	w.record(1, unix.IN_CREATE, "another")
	if w.window.firstLoss != "pending_path_limit" || w.window.pathOverflows != 1 || len(w.pending) != 0 {
		t.Fatal("missing fallback for a new path beyond the budget")
	}
}

func TestLossReasonsAndRecovery(t *testing.T) {
	var messages []string
	var issues []alert.Code
	w := &watcher{
		logf:  func(format string, args ...any) { messages = append(messages, fmt.Sprintf(format, args...)) },
		issue: func(code alert.Code) { issues = append(issues, code) },
	}
	overflow := make([]byte, unix.SizeofInotifyEvent)
	binary.NativeEndian.PutUint32(overflow[4:], unix.IN_Q_OVERFLOW)
	w.consume(overflow)
	w.consume(overflow)
	w.consume([]byte{1})
	_, first := w.drain()
	if first.kernelOverflows != 2 || first.malformed != 1 || len(issues) != 1 || issues[0] != alert.FileEventsLost {
		t.Fatalf("loss window=%+v issues=%v", first, issues)
	}
	bad := make([]byte, unix.SizeofInotifyEvent)
	binary.NativeEndian.PutUint32(bad[12:], 16)
	w.consume(bad)
	_, second := w.drain()
	if second.malformed != 1 || second.kernelOverflows != 0 || len(issues) != 2 {
		t.Fatalf("new loss during recovery: %+v issues=%v", second, issues)
	}
	if len(messages) != 2 || !strings.Contains(messages[0], "reason=kernel_queue_overflow") ||
		!strings.Contains(messages[1], "reason=malformed_event") {
		t.Fatalf("missing or repeated diagnostics: %v", messages)
	}
}

func TestCalibrationPrunesMovedDirectoriesAndWatchesReplacements(t *testing.T) {
	home, outside := t.TempDir(), t.TempDir()
	c := testDiskCollector(t)
	old := filepath.Join(home, "old")
	must(t, os.MkdirAll(filepath.Join(old, "child"), 0700))
	calibrate(t, c, home)
	must(t, os.Rename(old, filepath.Join(outside, "gone")))
	must(t, os.Mkdir(old, 0700))
	calibrate(t, c, home)
	if count, _, _ := c.watcher.state(); count != 2 {
		t.Fatalf("want two watches after move and replacement, got %d", count)
	}
	c.watcher.drain()
	must(t, os.WriteFile(filepath.Join(old, "new"), []byte("data"), 0600))
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		paths, _ := c.watcher.drain()
		if _, ok := paths[watchTarget{home, "old/new"}]; ok {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("replacement directory no longer watched")
}
