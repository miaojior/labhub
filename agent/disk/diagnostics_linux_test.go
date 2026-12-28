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
	trigger := watchTarget{"/home/test", "project/cache/trigger"}
	w := &watcher{
		byWD:    map[int]map[watchTarget]struct{}{1: {dir: {}}, 2: {trigger: {}}},
		pending: make(map[watchTarget]scanMode), diagnostics: newEventReport(),
		reports: make(chan *eventReport, 2),
	}
	for i := range maxPendingPaths {
		w.pending[watchTarget{dir.home, fmt.Sprintf("pending/%d", i)}] = shallowDirectory
	}
	w.record(2, unix.IN_CREATE, "new")
	w.record(1, unix.IN_CREATE, "changed")
	w.record(1, unix.IN_DELETE_SELF, "")
	paths, window := w.drain()
	report := <-w.reports
	if report.total.events != 3 || report.stale != 1 || report.pending != 1 || report.loss != "" ||
		window.coalescedHomes != 1 || paths[watchTarget{dir.home, "."}] != recursive {
		t.Fatalf("unexpected snapshot %+v", report)
	}
	w.record(2, unix.IN_CLOSE_WRITE, "another")
	_, secondWindow := w.drain()
	next := <-w.reports
	if next.total.closed != 1 || next.total.added != 0 || secondWindow.firstLoss != "" || report.total.closed != 0 {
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
	_, _, err := c.scanHome(home, tasks("gone/subdir/file", "gone/other"), false)
	must(t, err)
	waitFor(`stale_events=2 component="gone"`)
	must(t, os.Symlink(t.TempDir(), filepath.Join(home, "link")))
	_, _, err = c.scanHome(home, tasks("link/subdir/file"), false)
	if !errors.Is(err, unix.ENOTDIR) && !errors.Is(err, unix.ELOOP) {
		t.Fatal("expected unsafe parent", err)
	}
	waitFor(`stage=open_parent parent="link/subdir" component="link"`)
	signals <- unix.SIGUSR2
	waitFor("info disabled")
	_, _, err = c.scanHome(home, tasks(filepath.Join("gone", "file")), false)
	if err != nil || len(logs) != 0 {
		t.Fatal("disabled diagnostics affected recovery", err)
	}
}
