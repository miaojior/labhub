package disk

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/unix"

	"icps-labhub/internal/alert"
)

type scanMode uint8

const (
	shallowDirectory scanMode = iota
	recursive
)

type watchTarget struct {
	home string
	path string // Relative to the physical home root.
}

type registration struct {
	wd         int
	generation uint64
}

// Counts since the last drain, including events that arrived during a scan.
type eventWindow struct {
	events, ignored, peak                      int
	kernelOverflows, coalescedHomes, malformed int
	firstLoss                                  string
}

type watchStats struct {
	added, reused, removed, addErrors int
}

type watcher struct {
	fd    int
	file  *os.File
	done  chan struct{}
	logf  func(string, ...any)
	issue func(alert.Code)

	mu          sync.Mutex
	byHome      map[string]map[string]registration
	byWD        map[int]map[watchTarget]struct{}
	pending     map[watchTarget]scanMode
	window      eventWindow
	round       uint64
	failed      bool
	ignored     map[string]bool
	diagnostics *eventReport // guarded by mu, nil outside an INFO session
	reports     chan *eventReport

	// Only the serial scanner advances generations and changes these counts.
	generation uint64
	stats      watchStats
}

const watchMask = unix.IN_ONLYDIR | unix.IN_CREATE | unix.IN_DELETE | unix.IN_MODIFY |
	unix.IN_CLOSE_WRITE | unix.IN_ATTRIB | unix.IN_MOVED_FROM | unix.IN_MOVED_TO |
	unix.IN_DELETE_SELF | unix.IN_MOVE_SELF | unix.IN_UNMOUNT

const maxPendingPaths = 65536

func startWatcher(logf func(string, ...any), issue func(alert.Code), ignored map[string]bool) *watcher {
	w := &watcher{
		byHome:  make(map[string]map[string]registration),
		byWD:    make(map[int]map[watchTarget]struct{}),
		pending: make(map[watchTarget]scanMode),
		reports: make(chan *eventReport, 4),
		logf:    logf,
		issue:   issue,
		ignored: ignored,
	}
	fd, err := unix.InotifyInit1(unix.IN_CLOEXEC | unix.IN_NONBLOCK)
	if err != nil {
		w.failed = true
		w.reportIssue(alert.InotifyUnavailable)
		logf("disk: inotify disabled, hourly scans will cover home directories: %v", err)
		return w
	}
	w.file = os.NewFile(uintptr(fd), "home capacity inotify")
	w.fd = fd
	w.done = make(chan struct{})
	go w.readEvents()
	return w
}

func (w *watcher) close() {
	if w.file != nil {
		_ = w.file.Close()
		<-w.done
	}
}

func (w *watcher) add(target watchTarget, dirFD int) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.failed {
		return nil // The scheduler already knows to use full scans.
	}
	// Revalidate through the open directory. The same inode returns the same
	// descriptor, even when reached under a different name after a rename.
	wd, err := unix.InotifyAddWatch(w.fd, "/proc/self/fd/"+strconv.Itoa(dirFD), watchMask)
	if err != nil {
		w.stats.addErrors++
		return err
	}
	paths := w.byHome[target.home]
	if paths == nil {
		paths = make(map[string]registration)
		w.byHome[target.home] = paths
	}
	if old, exists := paths[target.path]; exists && old.wd != wd {
		w.remove(target, old.wd)
	}
	if w.byWD[wd] == nil {
		w.byWD[wd] = make(map[watchTarget]struct{})
		w.stats.added++
	} else {
		w.stats.reused++
	}
	w.byWD[wd][target] = struct{}{}
	paths[target.path] = registration{wd, w.generation}
	return nil
}

// remove requires the watcher lock. An inode may have other live aliases.
func (w *watcher) remove(target watchTarget, wd int) {
	delete(w.byHome[target.home], target.path)
	delete(w.byWD[wd], target)
	if len(w.byWD[wd]) == 0 {
		delete(w.byWD, wd)
		if _, err := unix.InotifyRmWatch(w.fd, uint32(wd)); err == nil {
			w.stats.removed++
		}
	}
}

// The scanner is the sole writer adding paths. Between batches the reader
// may delete entries on IN_IGNORED, so never retain a descriptor across unlock.
func (w *watcher) prune(home string, stale func(string, registration) bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	paths := w.byHome[home]
	visited := 0
	for path, reg := range paths {
		if stale(path, reg) {
			w.remove(watchTarget{home, path}, reg.wd)
		}
		visited++
		if visited%256 == 0 {
			w.mu.Unlock()
			runtime.Gosched()
			w.mu.Lock()
		}
	}
	if len(paths) == 0 {
		delete(w.byHome, home)
	}
}

func (w *watcher) discardHome(home string) {
	w.prune(home, func(string, registration) bool { return true })
}

func (w *watcher) discardPath(home, path string) {
	prefix := path + "/"
	w.prune(home, func(candidate string, _ registration) bool {
		return candidate == path || strings.HasPrefix(candidate, prefix)
	})
}

func (w *watcher) drain() (map[watchTarget]scanMode, eventWindow) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.rotateReport("drain")
	w.round++
	paths, window := w.pending, w.window
	w.pending, w.window = make(map[watchTarget]scanMode), eventWindow{}
	return paths, window
}

func (w *watcher) unavailable() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.failed
}

func (w *watcher) state() (watches, pending int, loss string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.byWD), len(w.pending), w.window.firstLoss
}

func (w *watcher) readEvents() {
	defer close(w.done)
	buf := make([]byte, 64*1024)
	for {
		n, err := w.file.Read(buf)
		if err != nil {
			if !errors.Is(err, os.ErrClosed) {
				w.mu.Lock()
				w.failed = true
				w.mu.Unlock()
				w.reportIssue(alert.InotifyUnavailable)
				w.logf("disk: inotify stopped, hourly scans will cover home directories: %v", err)
			}
			return
		}
		w.consume(buf[:n])
	}
}

func (w *watcher) consume(data []byte) {
	w.mu.Lock()
	before := w.window
	for len(data) > 0 {
		if len(data) < unix.SizeofInotifyEvent {
			w.window.malformed++
			w.eventsLost("malformed_event")
			break
		}
		size := binary.NativeEndian.Uint32(data[12:16])
		if size > uint32(len(data)-unix.SizeofInotifyEvent) {
			w.window.malformed++
			w.eventsLost("malformed_event")
			break
		}
		wd := int(int32(binary.NativeEndian.Uint32(data[0:4])))
		mask := binary.NativeEndian.Uint32(data[4:8])
		end := unix.SizeofInotifyEvent + int(size)
		name := data[unix.SizeofInotifyEvent:end]
		if zero := bytes.IndexByte(name, 0); zero >= 0 {
			name = name[:zero]
		}
		w.record(wd, mask, string(name))
		data = data[end:]
	}
	after, watches, removed, round := w.window, len(w.byWD), w.stats.removed, w.round
	w.mu.Unlock()

	// Limit warning volume during bursts and keep journal I/O out of the lock.
	if before.firstLoss == "" && after.firstLoss != "" {
		w.logf("disk: file events lost reason=%s round=%d watches=%d pending_peak=%d pending_limit=%d events=%d ignored=%d removed_total=%d",
			after.firstLoss, round, watches, after.peak, maxPendingPaths, after.events, after.ignored, removed)
	}
}

func (w *watcher) record(wd int, mask uint32, name string) {
	w.window.events++
	if mask&unix.IN_Q_OVERFLOW != 0 {
		w.window.kernelOverflows++
		w.eventsLost("kernel_queue_overflow")
		return
	}
	for registered := range w.byWD[wd] {
		if mask&unix.IN_IGNORED != 0 {
			delete(w.byHome[registered.home], registered.path)
		}
		if w.window.firstLoss != "" && w.diagnostics == nil {
			continue
		}
		if name != "" && w.ignored[filepath.Join(registered.home, filepath.Join(registered.path, name))] {
			continue
		}
		if w.diagnostics != nil {
			w.diagnostics.record(registered, mask, false, name != "")
		}
		if w.window.firstLoss != "" {
			continue
		}
		if registered.path == "." && (name != "" || mask&(unix.IN_DELETE_SELF|unix.IN_MOVE_SELF|unix.IN_UNMOUNT) != 0) {
			w.enqueue(registered, recursive)
		} else {
			w.enqueue(registered, shallowDirectory)
		}
	}
	if mask&unix.IN_IGNORED != 0 {
		w.window.ignored++
		delete(w.byWD, wd)
	}
}

// enqueue bounds memory by folding a busy home's work into a single root
// calibration marker. Event loss is reserved for kernel-level uncertainty.
func (w *watcher) enqueue(target watchTarget, mode scanMode) {
	if mode == shallowDirectory {
		for path := target.path; ; path = filepath.Dir(path) {
			if existing, ok := w.pending[watchTarget{target.home, path}]; ok && existing == recursive {
				return
			}
			if path == "." {
				break
			}
		}
	}
	if current, ok := w.pending[target]; ok {
		if mode <= current {
			return
		}
		w.pending[target] = mode
	}
	if _, ok := w.pending[target]; ok {
		return
	}
	if len(w.pending) >= maxPendingPaths {
		for pending := range w.pending {
			if pending.home == target.home {
				delete(w.pending, pending)
			}
		}
		w.pending[watchTarget{target.home, "."}] = recursive
		w.window.coalescedHomes++
		w.window.peak = max(w.window.peak, len(w.pending))
		return
	}
	w.pending[target] = mode
	w.window.peak = max(w.window.peak, len(w.pending))
}

// eventsLost requires the watcher lock.
func (w *watcher) eventsLost(reason string) {
	if w.window.firstLoss == "" {
		w.window.firstLoss = reason
		w.rotateReport(reason)
		w.reportIssue(alert.FileEventsLost)
		clear(w.pending)
	}
}

func (w *watcher) reportIssue(code alert.Code) {
	if w.issue != nil {
		w.issue(code)
	}
}
