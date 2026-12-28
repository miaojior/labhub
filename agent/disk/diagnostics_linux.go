package disk

import (
	"cmp"
	"context"
	"os"
	"os/signal"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const diagnosticDuration = 24 * time.Hour

type activity struct {
	events, added, created, deleted, moved, modified, closed, attributes int
}

func (a *activity) count(mask uint32, added bool) {
	a.events++
	if added {
		a.added++
	}
	if mask&unix.IN_CREATE != 0 {
		a.created++
	}
	if mask&(unix.IN_DELETE|unix.IN_DELETE_SELF) != 0 {
		a.deleted++
	}
	if mask&(unix.IN_MOVED_FROM|unix.IN_MOVED_TO|unix.IN_MOVE_SELF) != 0 {
		a.moved++
	}
	if mask&unix.IN_MODIFY != 0 {
		a.modified++
	}
	if mask&unix.IN_CLOSE_WRITE != 0 {
		a.closed++
	}
	if mask&unix.IN_ATTRIB != 0 {
		a.attributes++
	}
}

// Reports own their counters. The reader only swaps a pointer while holding
// the watch lock. Formatting, sorting and journald I/O run outside that lock.
type eventReport struct {
	started                             time.Time
	elapsed                             time.Duration
	round                               uint64
	reason, loss                        string
	pending, watches, overflow, dropped int
	total                               activity
	homes, dirs                         map[watchTarget]*activity
	changedDirs                         map[watchTarget]bool
	stale                               int
	example                             watchTarget
}

func newEventReport() *eventReport {
	return &eventReport{
		started: time.Now(), homes: make(map[watchTarget]*activity),
		dirs: make(map[watchTarget]*activity), changedDirs: make(map[watchTarget]bool),
	}
}

// Limit both cardinality and retained string size, even for deep build trees.
func directoryPrefix(path string) string {
	parts := 0
	for i := 0; i < len(path) && i < 160; i++ {
		if path[i] == '/' {
			parts++
			if parts == 3 {
				return path[:i]
			}
		}
	}
	return path[:min(len(path), 160)]
}

func (r *eventReport) record(dir watchTarget, mask uint32, added, child bool) {
	r.total.count(mask, added)
	if child && mask&(unix.IN_CREATE|unix.IN_MOVED_TO|unix.IN_DELETE|unix.IN_MOVED_FROM|unix.IN_MODIFY|unix.IN_CLOSE_WRITE|unix.IN_ATTRIB) != 0 && len(r.changedDirs) < 1024 {
		r.changedDirs[dir] = true
	}
	if mask&(unix.IN_DELETE_SELF|unix.IN_MOVE_SELF) != 0 && r.changedDirs[dir] {
		r.stale++
		r.example = dir
		delete(r.changedDirs, dir)
	}
	r.count(r.homes, watchTarget{home: dir.home}, 256, mask, added)
	dir.path = directoryPrefix(dir.path)
	r.count(r.dirs, dir, 1024, mask, added)
}

func (r *eventReport) count(groups map[watchTarget]*activity, key watchTarget, limit int, mask uint32, added bool) {
	entry := groups[key]
	if entry == nil {
		if len(groups) >= limit {
			r.overflow++
			return
		}
		entry = &activity{}
		key.path = strings.Clone(key.path)
		groups[key] = entry
	}
	entry.count(mask, added)
}

func (w *watcher) diagnosticsEnabled() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.diagnostics != nil
}

// Called with w.mu held. Do not delay inotify reads for a slow journal.
func (w *watcher) rotateReport(reason string) {
	r := w.diagnostics
	if r == nil {
		return
	}
	r.elapsed, r.reason, r.round = time.Since(r.started), reason, w.round
	r.pending, r.watches, r.loss = len(w.pending), len(w.byWD), w.window.firstLoss
	w.diagnostics = newEventReport()
	select {
	case w.reports <- r:
	default:
		w.diagnostics.dropped = r.dropped + 1
	}
}

func (r *eventReport) log(info func(string, ...any)) {
	info("disk: info window round=%d reason=%s elapsed=%s events=%d new_paths=%d pending=%d watches=%d loss=%q ungrouped=%d dropped_reports=%d",
		r.round, r.reason, r.elapsed.Round(time.Millisecond), r.total.events, r.total.added, r.pending, r.watches, r.loss, r.overflow, r.dropped)
	if r.stale > 0 {
		info("disk: info parent_changed round=%d count=%d example_home=%q example_dir=%q", r.round, r.stale, r.example.home, r.example.path)
	}
	for _, groups := range []map[watchTarget]*activity{r.homes, r.dirs} {
		keys := make([]watchTarget, 0, len(groups))
		for k := range groups {
			keys = append(keys, k)
		}
		// Include both the largest queue contributors and repeated writes.
		slices.SortFunc(keys, func(a, b watchTarget) int {
			return cmp.Or(cmp.Compare(groups[b].added, groups[a].added), cmp.Compare(groups[b].events, groups[a].events),
				strings.Compare(a.home, b.home), strings.Compare(a.path, b.path))
		})
		if len(keys) == 0 {
			continue
		}
		busiest := slices.MaxFunc(keys, func(a, b watchTarget) int {
			return cmp.Compare(groups[a].events, groups[b].events)
		})
		top := keys[:min(4, len(keys))]
		if !slices.Contains(top, busiest) {
			top = append(top, busiest)
		}
		for _, key := range top {
			a := groups[key]
			info("disk: info activity round=%d home=%q dir=%q events=%d new_paths=%d create=%d delete=%d move=%d modify=%d close_write=%d attrib=%d",
				r.round, key.home, key.path, a.events, a.added, a.created, a.deleted, a.moved, a.modified, a.closed, a.attributes)
		}
	}
}

type scanProgress struct {
	mu                     sync.Mutex
	home, stage, directory string
	started                time.Time
	entries                int
}

func (p *scanProgress) start(home string) {
	p.mu.Lock()
	p.home, p.stage, p.directory, p.started, p.entries = home, "open", "", time.Now(), 0
	p.mu.Unlock()
}

func (p *scanProgress) update(stage, dir string, entries int) {
	p.mu.Lock()
	p.stage, p.directory, p.entries = stage, directoryPrefix(dir), entries
	p.mu.Unlock()
}

func (p *scanProgress) log(info func(string, ...any)) {
	p.mu.Lock()
	home, stage, dir, entries, started := p.home, p.stage, p.directory, p.entries, p.started
	p.mu.Unlock()
	if home != "" {
		info("disk: info scan home=%q stage=%s elapsed=%s entries=%d dir=%q", home, stage, time.Since(started).Round(time.Second), entries, dir)
	}
}

func (c *collector) diagnosticLoop(ctx context.Context, signals <-chan os.Signal) {
	w := c.watcher
	var ticks, expiry <-chan time.Time
	var ticker *time.Ticker
	var timer *time.Timer
	stop := func() {
		if ticker != nil {
			ticker.Stop()
			timer.Stop()
			ticks, expiry = nil, nil
		}
		w.mu.Lock()
		w.diagnostics = nil
		w.mu.Unlock()
	}
	defer stop()
	for {
		select {
		case <-ctx.Done():
			return
		case sig := <-signals:
			if sig == unix.SIGUSR2 {
				stop()
				c.cfg.Infof("disk: info disabled")
				continue
			}
			if ticks == nil {
				w.mu.Lock()
				w.diagnostics = newEventReport()
				w.mu.Unlock()
				ticker = time.NewTicker(time.Minute)
				timer = time.NewTimer(diagnosticDuration)
				ticks, expiry = ticker.C, timer.C
			} else {
				timer.Reset(diagnosticDuration)
			}
			c.cfg.Infof("disk: info enabled duration=%s interval=1m", diagnosticDuration)
			c.progress.log(c.cfg.Infof)
		case <-expiry:
			stop()
			c.cfg.Infof("disk: info expired")
		case <-ticks:
			w.mu.Lock()
			w.rotateReport("minute")
			w.mu.Unlock()
			c.progress.log(c.cfg.Infof)
		case report := <-w.reports:
			report.log(c.cfg.Infof)
		}
	}
}

func (c *collector) startDiagnostics() func() {
	ctx, cancel := context.WithCancel(c.ctx)
	signals := make(chan os.Signal, 2)
	signal.Notify(signals, unix.SIGUSR1, unix.SIGUSR2)
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.diagnosticLoop(ctx, signals)
	}()
	return func() {
		signal.Stop(signals)
		cancel()
		<-done
	}
}
