package disk

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestDiagnosticQueueSnapshot(t *testing.T) {
	dir := watchTarget{"/home/test", "project/cache/tmp/jobs"}
	w := &watcher{
		byWD:    map[int]map[watchTarget]struct{}{1: {dir: {}}},
		pending: make(map[watchTarget]scanMode), diagnostics: newEventReport(),
		reports: make(chan *eventReport, 2),
	}
	for i := range maxPendingPaths {
		w.record(1, unix.IN_CREATE, fmt.Sprint(i))
	}
	w.record(1, unix.IN_MODIFY, "1")
	w.record(1, unix.IN_DELETE_SELF, "")
	report := <-w.reports
	if report.total.events != maxPendingPaths+2 || report.total.added != maxPendingPaths || report.stale != 1 ||
		report.pending != maxPendingPaths || report.loss != "pending_path_limit" || len(w.pending) != 0 {
		t.Fatalf("unexpected snapshot %+v", report)
	}
	w.record(1, unix.IN_CLOSE_WRITE, "another")
	w.drain()
	next := <-w.reports
	if next.total.closed != 1 || next.total.added != 0 || report.total.closed != 0 {
		t.Fatal("lost window admitted paths or altered a previous snapshot")
	}
	var lines []string
	report.log(func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) })
	if !strings.Contains(strings.Join(lines, "\n"), `dir="project/cache/tmp"`) {
		t.Fatalf("missing directory attribution: %v", lines)
	}
}

func TestDiagnosticControlsAndMissingParent(t *testing.T) {
	c := testDiskCollector(t)
	ctx, cancel := context.WithCancel(t.Context())
	logs := make(chan string, 20)
	c.cfg.Infof = func(format string, args ...any) { logs <- fmt.Sprintf(format, args...) }
	signals := make(chan os.Signal)
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.diagnosticLoop(ctx, signals)
	}()
	defer func() { cancel(); <-done }()
	waitFor := func(fragment string) {
		t.Helper()
		select {
		case line := <-logs:
			t.Log(line)
			if !strings.Contains(line, fragment) {
				t.Fatalf("want %q", fragment)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("missing log", fragment)
		}
	}
	home := t.TempDir()
	calibrate(t, c, home)
	signals <- unix.SIGUSR1
	waitFor("info enabled")
	_, _, err := c.scanHome(home, []string{"gone/subdir/file", "gone/other"}, false)
	must(t, err)
	waitFor(`stale_events=2 component="gone"`)
	must(t, os.Symlink(t.TempDir(), filepath.Join(home, "link")))
	_, _, err = c.scanHome(home, []string{"link/subdir/file"}, false)
	if !errors.Is(err, unix.ENOTDIR) && !errors.Is(err, unix.ELOOP) {
		t.Fatal("expected unsafe parent", err)
	}
	waitFor(`stage=open_parent parent="link/subdir" component="link"`)
	signals <- unix.SIGUSR2
	waitFor("info disabled")
	_, _, err = c.scanHome(home, []string{filepath.Join("gone", "file")}, false)
	if err != nil || len(logs) != 0 {
		t.Fatal("disabled diagnostics affected recovery", err)
	}
}
