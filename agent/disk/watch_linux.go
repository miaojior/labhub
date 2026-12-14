package disk

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/unix"

	"icps-labhub/internal/alert"
)

type scanMode uint8

const (
	changedEntry scanMode = iota
	shallowDirectory
	recursive
)

type watchTarget struct {
	home string
	path string // Relative to the physical home root.
}

type watcher struct {
	fd    int
	file  *os.File
	done  chan struct{}
	logf  func(string, ...any)
	issue func(alert.Code)

	mu       sync.Mutex
	byTarget map[watchTarget]int
	byWD     map[int]map[watchTarget]struct{}
	pending  map[watchTarget]scanMode
	overflow bool
	failed   bool
	ignored  map[string]bool
}

const watchMask = unix.IN_ONLYDIR | unix.IN_CREATE | unix.IN_DELETE | unix.IN_MODIFY |
	unix.IN_CLOSE_WRITE | unix.IN_ATTRIB | unix.IN_MOVED_FROM | unix.IN_MOVED_TO |
	unix.IN_DELETE_SELF | unix.IN_MOVE_SELF | unix.IN_UNMOUNT

const maxPendingPaths = 65536

func startWatcher(logf func(string, ...any), issue func(alert.Code), ignored map[string]bool) *watcher {
	w := &watcher{
		byTarget: make(map[watchTarget]int),
		byWD:     make(map[int]map[watchTarget]struct{}),
		pending:  make(map[watchTarget]scanMode),
		logf:     logf,
		issue:    issue,
		ignored:  ignored,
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
	// Use the open directory to avoid following a replacement symlink.
	wd, err := unix.InotifyAddWatch(w.fd, "/proc/self/fd/"+strconv.Itoa(dirFD), watchMask)
	if err != nil {
		return err
	}
	if old, exists := w.byTarget[target]; exists {
		if old == wd {
			return nil
		}
		w.remove(target)
	}
	if w.byWD[wd] == nil {
		w.byWD[wd] = make(map[watchTarget]struct{})
	}
	w.byWD[wd][target] = struct{}{}
	w.byTarget[target] = wd
	return nil
}

// remove requires the watcher lock.
func (w *watcher) remove(target watchTarget) {
	wd, exists := w.byTarget[target]
	if !exists {
		return
	}
	delete(w.byTarget, target)
	delete(w.byWD[wd], target)
	if len(w.byWD[wd]) == 0 {
		delete(w.byWD, wd)
		_, _ = unix.InotifyRmWatch(w.fd, uint32(wd))
	}
}

func (w *watcher) discardHome(home string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for target := range w.byTarget {
		if target.home == home {
			w.remove(target)
		}
	}
}

func (w *watcher) discardPath(home, path string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for target := range w.byTarget {
		if target.home == home && (target.path == path || strings.HasPrefix(target.path, path+"/")) {
			w.remove(target)
		}
	}
}

func (w *watcher) drain() (map[watchTarget]scanMode, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	paths, overflow := w.pending, w.overflow
	w.pending, w.overflow = make(map[watchTarget]scanMode), false
	return paths, overflow
}

func (w *watcher) unavailable() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.failed
}

func (w *watcher) readEvents() {
	defer close(w.done)
	buf := make([]byte, 64*1024)
	for {
		n, err := w.file.Read(buf)
		if err != nil {
			if !errors.Is(err, os.ErrClosed) {
				w.mu.Lock()
				w.failed, w.overflow = true, true
				w.mu.Unlock()
				w.reportIssue(alert.InotifyUnavailable)
				w.logf("disk: inotify stopped, hourly scans will cover home directories: %v", err)
			}
			return
		}
		w.mu.Lock()
		for data := buf[:n]; len(data) >= unix.SizeofInotifyEvent; {
			wd := int(int32(binary.NativeEndian.Uint32(data[0:4])))
			mask := binary.NativeEndian.Uint32(data[4:8])
			end := unix.SizeofInotifyEvent + int(binary.NativeEndian.Uint32(data[12:16]))
			if end > len(data) {
				w.eventsLost()
				break
			}
			name := data[unix.SizeofInotifyEvent:end]
			if zero := bytes.IndexByte(name, 0); zero >= 0 {
				name = name[:zero]
			}
			w.record(wd, mask, string(name))
			data = data[end:]
		}
		w.mu.Unlock()
	}
}

func (w *watcher) record(wd int, mask uint32, name string) {
	if mask&unix.IN_Q_OVERFLOW != 0 || len(w.pending) >= maxPendingPaths {
		w.eventsLost()
	}
	mode := changedEntry
	if mask&(unix.IN_IGNORED|unix.IN_UNMOUNT) != 0 || mask&unix.IN_ISDIR != 0 && mask&(unix.IN_MOVED_TO|unix.IN_CREATE) != 0 {
		mode = recursive
	}
	for registered := range w.byWD[wd] {
		if mask&unix.IN_IGNORED != 0 {
			delete(w.byTarget, registered)
		}
		if w.overflow {
			continue
		}
		target := registered
		if name != "" {
			target.path = filepath.Join(target.path, name)
		}
		if w.ignored[filepath.Join(target.home, target.path)] {
			continue
		}
		previous, exists := w.pending[target]
		if !exists || mode > previous {
			w.pending[target] = mode
		}
	}
	if mask&unix.IN_IGNORED != 0 {
		delete(w.byWD, wd)
	}
}

// eventsLost requires the watcher lock.
func (w *watcher) eventsLost() {
	if !w.overflow {
		w.reportIssue(alert.FileEventsLost)
	}
	w.overflow = true
	clear(w.pending)
}

func (w *watcher) reportIssue(code alert.Code) {
	if w.issue != nil {
		w.issue(code)
	}
}
