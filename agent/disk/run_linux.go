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
	c.reloadAccounts()
	c.scan(nil, true)
	for c.ctx.Err() == nil {
		select {
		case <-c.ctx.Done():
			return
		case <-incremental.C:
			c.reloadAccounts()
			paths, overflow := c.watcher.drain()
			if overflow {
				c.cfg.Logf("disk: file events lost, running full calibration")
			}
			c.scan(paths, overflow || c.watcher.unavailable())
		case <-full.C:
			c.reloadAccounts()
			c.scan(nil, true)
		}
	}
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
	byHome := make(map[string][]string)
	for target := range paths {
		byHome[target.home] = append(byHome[target.home], target.path)
	}
	visited := make(map[string]bool)
	for _, user := range c.users {
		root := user.root
		if visited[root] {
			continue
		}
		visited[root] = true
		home := c.homes[root]
		rebuild := full || home.needsFull || home.watchDeficit
		changed := byHome[root]
		if !rebuild && len(changed) == 0 {
			continue
		}
		if c.ctx.Err() != nil {
			return
		}
		started := time.Now()
		c.cfg.Logf("disk: scanning home %q full=%t changes=%d", root, rebuild, len(changed))
		total, deficit, err := c.scanHome(root, changed, rebuild)
		if err != nil {
			home.needsFull = true
			c.watcher.discardHome(root)
			if c.ctx.Err() == nil {
				c.cfg.reportIssue(alert.HomeScanFailed)
				c.cfg.Logf("disk: scan home %q failed: %v", root, err)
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
		c.cfg.Logf("disk: scanned home %q bytes=%d duration=%s partial_watch=%t", root, total, time.Since(started), deficit)
	}
}

func (c *collector) scanHome(root string, paths []string, full bool) (int64, bool, error) {
	fd, err := openHome(root)
	if err != nil {
		return 0, false, err
	}
	defer unix.Close(fd)
	info, err := readStatus(fd, ".")
	if err != nil {
		return 0, false, err
	}
	if info.id == c.fsRoot {
		return 0, false, errors.New("home resolves to filesystem root")
	}
	s := scanner{ctx: c.ctx, home: root, root: info, watcher: c.watcher}
	tx, err := c.index.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	if full {
		c.watcher.discardHome(root)
		if err := tx.startRescan(root); err != nil {
			return 0, false, err
		}
		if err := s.scanEntry(tx, fd, ".", "."); err != nil {
			return 0, false, err
		}
		if err := tx.finishRescan(c.ctx, root); err != nil {
			return 0, false, err
		}
	} else {
		slices.Sort(paths)
		refreshed := make(map[string]bool)
		for _, path := range paths {
			if path == "." {
				err = errors.New("root changed, full scan required")
				break
			}
			if filepath.IsAbs(path) || path == ".." || strings.HasPrefix(path, "../") {
				err = fmt.Errorf("invalid event path %q", path)
				break
			}
			parentFD, name, openErr := s.openParent(fd, path)
			if openErr != nil {
				err = openErr
				break
			}
			status, present, statusErr := s.status(parentFD, name, path)
			if statusErr != nil {
				unix.Close(parentFD)
				err = statusErr
				break
			}
			if !present || !status.isDir {
				c.watcher.discardPath(root, path)
			}
			if err = tx.removeTree(root, path); err == nil && present {
				err = s.scanEntry(tx, parentFD, name, path)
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
	total, err := tx.total(root)
	if err != nil {
		return 0, false, err
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	if s.watchError != nil {
		c.cfg.Logf("disk: incomplete inotify coverage for %q: %v", root, s.watchError)
	}
	return total, s.watchError != nil, nil
}
