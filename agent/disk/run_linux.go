package disk

import (
	"context"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"icps-labhub/internal/alert"
)

func (cfg *Config) defaults() error {
	for _, entry := range []struct {
		value *time.Duration
		name  string
		def   time.Duration
	}{
		{&cfg.SnapshotInterval, "snapshot interval", time.Minute},
		{&cfg.DebounceInterval, "debounce interval", 2 * time.Second},
		{&cfg.IncrementalInterval, "incremental interval", time.Hour},
		{&cfg.FullInterval, "full scan interval", 7 * 24 * time.Hour},
	} {
		if *entry.value < 0 {
			return fmt.Errorf("disk: %s must be positive", entry.name)
		}
		if *entry.value == 0 {
			*entry.value = entry.def
		}
	}
	if cfg.IndexPath == "" {
		cfg.IndexPath = "./data/disk-index.sqlite"
	}
	if cfg.Nice != nil && (*cfg.Nice < -20 || *cfg.Nice > 19) {
		return errors.New("disk: nice must be between -20 and 19")
	}
	if cfg.Logf == nil {
		cfg.Logf = log.Printf
	}
	if cfg.Infof == nil {
		cfg.Infof = cfg.Logf
	}
	return nil
}

type homeAccount struct {
	Account
	root string
}
type homeState struct{ needsFull, watchDeficit bool }
type collector struct {
	ctx      context.Context
	cfg      Config
	accounts func(context.Context) ([]Account, error)
	emit     func([]Sample)
	watcher  *watcher
	index    *persistentIndex
	fsRoot   inode
	homes    map[string]*homeState
	users    []homeAccount
	progress scanProgress
}

// Run performs all filesystem scans on a single low-priority thread. Results
// are emitted only after a successful home transaction, with its completion time.
func Run(ctx context.Context, cfg Config, accounts func(context.Context) ([]Account, error), emit func([]Sample)) error {
	if accounts == nil || emit == nil {
		return errors.New("disk: accounts and emit callbacks are required")
	}
	if err := cfg.defaults(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	root, err := readStatus(unix.AT_FDCWD, "/")
	if err != nil {
		return fmt.Errorf("disk: inspect filesystem root: %w", err)
	}
	index, err := openPersistentIndex(cfg.IndexPath)
	if err != nil {
		return fmt.Errorf("disk: open index: %w", err)
	}
	defer index.Close()
	indexPath, err := filepath.Abs(cfg.IndexPath)
	if err != nil {
		return fmt.Errorf("disk: resolve index path: %w", err)
	}
	indexDir, err := filepath.EvalSymlinks(filepath.Dir(indexPath))
	if err != nil {
		return fmt.Errorf("disk: resolve index directory: %w", err)
	}
	indexPath = filepath.Join(indexDir, filepath.Base(indexPath))
	ignored := map[string]bool{indexPath: true, indexPath + "-wal": true, indexPath + "-shm": true, indexPath + "-journal": true}
	watcher := startWatcher(cfg.Logf, cfg.reportIssue, ignored)
	defer watcher.close()
	c := &collector{ctx: ctx, cfg: cfg, accounts: accounts, emit: emit, watcher: watcher, index: index, fsRoot: root.id, homes: make(map[string]*homeState)}
	stopDiagnostics := c.startDiagnostics()
	defer stopDiagnostics()
	done := make(chan struct{})
	go func() { defer close(done); c.scanLoop() }()
	<-ctx.Done()
	<-done
	return ctx.Err()
}

func (c *collector) scanLoop() {
	runtime.LockOSThread()
	nice := 19
	if c.cfg.Nice != nil {
		nice = *c.cfg.Nice
	}
	if err := unix.Setpriority(unix.PRIO_PROCESS, 0, nice); err != nil {
		c.cfg.Logf("disk: set scan thread nice %d: %v", nice, err)
	}
	if c.cfg.IOIdle == nil || *c.cfg.IOIdle {
		const whoProcess, idleClass = 1, 3 << 13
		if _, _, errno := unix.Syscall(unix.SYS_IOPRIO_SET, whoProcess, 0, idleClass); errno != 0 {
			c.cfg.Logf("disk: set scan thread idle I/O priority: %v", errno)
		}
	}
	incremental := time.NewTicker(c.cfg.IncrementalInterval)
	defer incremental.Stop()
	full := time.NewTicker(c.cfg.FullInterval)
	defer full.Stop()
	c.runRound("startup")
	for c.ctx.Err() == nil {
		select {
		case <-c.ctx.Done():
			return
		case <-incremental.C:
			c.runRound("incremental")
		case <-full.C:
			c.runRound("scheduled")
		}
	}
}

func (c *collector) runRound(trigger string) {
	started := time.Now()
	before := c.watcher.stats
	c.reloadAccounts()
	paths, window := c.watcher.drain()
	if window.firstLoss != "" {
		trigger = window.firstLoss
		c.cfg.Logf("disk: file events lost, running full calibration round=%d reason=%s", c.watcher.round, trigger)
	} else if c.watcher.unavailable() {
		trigger = "watcher_unavailable"
	}
	c.cfg.Infof("disk: round started round=%d trigger=%s pending=%d pending_peak=%d events=%d ignored=%d kernel_overflows=%d coalesced_homes=%d malformed=%d",
		c.watcher.round, trigger, len(paths), window.peak, window.events, window.ignored, window.kernelOverflows, window.coalescedHomes, window.malformed)
	c.scan(paths, trigger != "incremental")
	after := c.watcher.stats
	watches, pending, loss := c.watcher.state()
	c.cfg.Infof("disk: round finished round=%d duration=%s watches=%d added=%d reused=%d removed=%d add_errors=%d pending=%d next_loss=%q cancelled=%t",
		c.watcher.round, time.Since(started), watches, after.added-before.added, after.reused-before.reused,
		after.removed-before.removed, after.addErrors-before.addErrors, pending, loss, c.ctx.Err() != nil)
}

func (c *collector) reloadAccounts() {
	accounts, err := c.accounts(c.ctx)
	if err != nil {
		if c.ctx.Err() == nil {
			c.cfg.Logf("disk: refresh home accounts: %v", err)
		}
		return
	}
	active := make(map[string]bool)
	seen := make(map[uint32]bool)
	users := make([]homeAccount, 0, len(accounts))
	for _, account := range accounts {
		if account.UID > 0 && account.UID < 1000 {
			continue
		}
		if seen[account.UID] || !filepath.IsAbs(account.HomePath) || account.HomePath == "/" {
			continue
		}
		root, err := filepath.EvalSymlinks(account.HomePath)
		if err != nil || root == "/" {
			continue
		}
		seen[account.UID], active[root] = true, true
		if c.homes[root] == nil {
			c.homes[root] = &homeState{needsFull: true}
		}
		users = append(users, homeAccount{account, root})
	}
	for root := range c.homes {
		if !active[root] {
			c.watcher.discardHome(root)
			delete(c.homes, root)
		}
	}
	slices.SortFunc(users, func(a, b homeAccount) int {
		if a.UID < b.UID {
			return -1
		}
		if a.UID > b.UID {
			return 1
		}
		return 0
	})
	c.users = users
}

func (c *collector) scan(paths map[watchTarget]scanMode, full bool) {
	byHome := make(map[string]map[string]scanMode)
	for target, mode := range paths {
		if byHome[target.home] == nil {
			byHome[target.home] = make(map[string]scanMode)
		}
		byHome[target.home][target.path] = mode
	}
	visited := make(map[string]bool)
	for _, user := range c.users {
		root := user.root
		if visited[root] {
			continue
		}
		visited[root] = true
		home := c.homes[root]
		changed := byHome[root]
		_, coalesced := changed["."]
		rebuild := full || home.needsFull || home.watchDeficit || coalesced && changed["."] == recursive
		if !rebuild && len(changed) == 0 {
			continue
		}
		if c.ctx.Err() != nil {
			return
		}
		started := time.Now()
		before := c.watcher.stats
		c.cfg.Infof("disk: scanning home %q full=%t changes=%d round=%d needs_full=%t watch_deficit=%t", root, rebuild, len(changed), c.watcher.round, home.needsFull, home.watchDeficit)
		total, deficit, err := c.scanHome(root, changed, rebuild)
		if err != nil {
			home.needsFull = true
			if c.ctx.Err() == nil {
				c.cfg.reportIssue(alert.HomeScanFailed)
				c.cfg.Logf("disk: scan home %q failed: %v round=%d duration=%s", root, err, c.watcher.round, time.Since(started))
			}
			continue
		}
		home.needsFull, home.watchDeficit = false, deficit
		timestamp := time.Now().UTC()
		samples := make([]Sample, 0, 1)
		for _, account := range c.users {
			if account.root == root {
				samples = append(samples, Sample{Timestamp: timestamp, UID: account.UID, HomePath: account.HomePath, UsedBytes: total})
			}
		}
		c.emit(samples)
		after := c.watcher.stats
		c.cfg.Infof("disk: scanned home %q bytes=%d duration=%s partial_watch=%t round=%d added=%d reused=%d removed=%d add_errors=%d",
			root, total, time.Since(started), deficit, c.watcher.round, after.added-before.added,
			after.reused-before.reused, after.removed-before.removed, after.addErrors-before.addErrors)
	}
}

func (c *collector) scanHome(root string, paths map[string]scanMode, full bool) (int64, bool, error) {
	c.progress.start(root)
	defer c.progress.start("")
	fd, err := openHome(root)
	if err != nil {
		return 0, false, fmt.Errorf("open home: %w", err)
	}
	defer unix.Close(fd)
	info, err := readStatus(fd, ".")
	if err != nil {
		return 0, false, err
	}
	if info.id == c.fsRoot {
		return 0, false, errors.New("home resolves to filesystem root")
	}
	s := scanner{ctx: c.ctx, home: root, root: info, watcher: c.watcher, progress: &c.progress}
	c.progress.update("index_begin", "", 0)
	tx, err := c.index.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	var staleEvents int
	var missingExample string
	if full {
		// Mark live registrations as we traverse, without tearing down the
		// existing watches or opening a blind spot during calibration.
		c.watcher.generation++
		if err := tx.startRescan(root); err != nil {
			return 0, false, err
		}
		if err := s.scanEntry(tx, fd, ".", "."); err != nil {
			return 0, false, err
		}
		c.progress.update("index_cleanup", "", s.entries)
		if err := tx.finishRescan(c.ctx, root); err != nil {
			return 0, false, err
		}
	} else {
		ordered := make([]string, 0, len(paths))
		for path := range paths {
			ordered = append(ordered, path)
		}
		slices.Sort(ordered)
		refreshed := make(map[string]bool)
		var missingPrefix string
		for i, requested := range ordered {
			mode := paths[requested]
			c.progress.update("incremental", requested, s.entries)
			if requested == "." {
				if mode == recursive {
					err = errors.New("recursive root task must be handled as a full scan")
					break
				}
				err = s.scanShallow(tx, fd, ".")
				if err != nil {
					break
				}
				continue
			}
			if !filepath.IsLocal(requested) || filepath.Clean(requested) != requested {
				err = fmt.Errorf("invalid event path %q", requested)
				break
			}
			// Sorted descendants of an already removed subtree need no more work.
			if missingPrefix != "" && strings.HasPrefix(requested, missingPrefix) {
				staleEvents++
				missingExample = strings.TrimSuffix(missingPrefix, "/")
				continue
			}
			parentFD, path, openErr := s.openParent(fd, requested)
			if openErr != nil {
				if c.watcher.diagnosticsEnabled() {
					c.cfg.Infof("disk: info failure home=%q stage=open_parent parent=%q component=%q change=%d/%d error=%q", root, filepath.Dir(requested), path, i+1, len(paths), openErr)
				}
				err = openErr
				break
			}
			name := filepath.Base(path)
			status, present, statusErr := s.status(parentFD, name, path)
			if statusErr != nil {
				unix.Close(parentFD)
				err = statusErr
				break
			}
			if path != requested {
				staleEvents++
				missingExample = path
			}
			if !present {
				missingPrefix = path + "/"
			}
			if !present || !status.isDir {
				c.watcher.discardPath(root, path)
			}
			if mode == recursive || !present || !status.isDir {
				if err = tx.removeTree(root, path); err == nil && present {
					err = s.scanEntry(tx, parentFD, name, path)
				}
			} else {
				dirFD, openErr := unix.Openat(parentFD, name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
				if openErr != nil {
					err = openErr
				} else {
					opened, statusErr := readStatus(dirFD, ".")
					if statusErr != nil {
						err = statusErr
					} else if opened.id != status.id {
						err = fmt.Errorf("directory %q changed during shallow scan", path)
					} else {
						err = s.scanShallow(tx, dirFD, path)
					}
					unix.Close(dirFD)
				}
			}
			parent := filepath.Dir(path)
			if err == nil && !refreshed[parent] {
				err = s.scanShallow(tx, parentFD, parent)
				refreshed[parent] = true
			}
			unix.Close(parentFD)
			if err != nil {
				break
			}
		}
	}
	if err != nil {
		return 0, false, err
	}
	c.progress.update("index_total", "", s.entries)
	total, err := tx.total(root)
	if err != nil {
		return 0, false, err
	}
	c.progress.update("index_commit", "", s.entries)
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	if staleEvents > 0 && c.watcher.diagnosticsEnabled() {
		c.cfg.Infof("disk: info reconciled home=%q stale_events=%d component=%q round=%d", root, staleEvents, missingExample, c.watcher.round)
	}
	if full {
		c.progress.update("prune", "", s.entries)
		c.watcher.prune(root, func(_ string, reg registration) bool {
			return reg.generation != c.watcher.generation
		})
	}
	if s.watchError != nil {
		c.cfg.Logf("disk: incomplete inotify coverage for %q: %v round=%d", root, s.watchError, c.watcher.round)
	}
	return total, s.watchError != nil, nil
}
