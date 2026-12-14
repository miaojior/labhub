package disk

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestRunScansOnlyRootAndRegularUserHomes(t *testing.T) {
	root := Account{UID: 0, HomePath: t.TempDir()}
	service := Account{UID: 999, HomePath: t.TempDir()}
	user := Account{UID: 1000, HomePath: t.TempDir()}
	batches := startTestCollector(t, Config{}, []Account{service, user, root})

	waitForCapacity(t, batches, allocated(t, root.HomePath), []Account{root})
	waitForCapacity(t, batches, allocated(t, user.HomePath), []Account{user})
}

func TestRunUpdatesCapacityFromFilesystemEvents(t *testing.T) {
	home, outside := t.TempDir(), t.TempDir()
	created := filepath.Join(home, "new-directory")
	must(t, os.Mkdir(created, 0755))
	file := filepath.Join(created, "sparse")
	must(t, os.WriteFile(file, make([]byte, 8192), 0600))
	must(t, os.Truncate(file, 1<<30))
	link := filepath.Join(home, "hardlink")
	must(t, os.Link(file, link))
	outsideFile := filepath.Join(outside, "outside-file")
	must(t, os.WriteFile(outsideFile, make([]byte, 65536), 0600))
	symlink := filepath.Join(home, "outside")
	must(t, os.Symlink(outside, symlink))
	alias := filepath.Join(outside, "home-alias")
	must(t, os.Symlink(home, alias))
	rootAlias := filepath.Join(outside, "root-alias")
	must(t, os.Symlink("/", rootAlias))
	batches := startTestCollector(t, Config{}, []Account{{1000, home}, {1001, alias}, {1002, rootAlias}})
	await := func(want int64) {
		t.Helper()
		samples := waitForCapacity(t, batches, want, []Account{{1000, home}, {1001, alias}})
		if samples[0].Timestamp.IsZero() || !samples[0].Timestamp.Equal(samples[1].Timestamp) {
			t.Fatalf("unexpected snapshot timestamps: %+v", samples)
		}
	}
	await(allocated(t, home, created, file, symlink))

	f, err := os.OpenFile(link, os.O_WRONLY, 0)
	must(t, err)
	_, err = f.WriteAt(make([]byte, 16384), 1<<28)
	must(t, err)
	must(t, f.Close())
	await(allocated(t, home, created, file, symlink))

	moved := filepath.Join(home, "moved")
	must(t, os.Rename(created, moved))
	must(t, os.Remove(link))
	added := filepath.Join(moved, "added")
	must(t, os.WriteFile(added, make([]byte, 16384), 0600))
	await(allocated(t, home, moved, filepath.Join(moved, "sparse"), added, symlink))

	must(t, os.RemoveAll(moved))
	await(allocated(t, home, symlink))
}

func TestRunCalibratesChangesInotifyCannotSee(t *testing.T) {
	const calibrationCycle = 250 * time.Millisecond
	for _, tc := range []struct {
		name string
		cfg  Config
	}{
		{"affected directory", Config{IncrementalInterval: calibrationCycle}},
		{"full home", Config{FullInterval: calibrationCycle}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home, outside := t.TempDir(), t.TempDir()
			file := filepath.Join(home, "original")
			must(t, os.WriteFile(file, make([]byte, 8192), 0600))
			link := filepath.Join(outside, "outside-hardlink")
			must(t, os.Link(file, link))
			users := []Account{{1000, home}}
			batches := startTestCollector(t, tc.cfg, users)
			waitForCapacity(t, batches, allocated(t, home, file), users)

			// Directory watches do not receive file writes through paths outside
			// the watched directory. Mark it affected through a separate change.
			if tc.cfg.IncrementalInterval != 0 {
				marker := filepath.Join(home, "marker")
				must(t, os.WriteFile(marker, nil, 0600))
			}
			f, err := os.OpenFile(link, os.O_WRONLY|os.O_SYNC, 0)
			must(t, err)
			_, err = f.WriteAt(make([]byte, 16384), 1<<28)
			must(t, err)
			must(t, f.Close())
			waitForCapacity(t, batches, allocated(t, home, file), users)
		})
	}
}

func startTestCollector(t *testing.T, cfg Config, accounts []Account) <-chan []Sample {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	batches := make(chan []Sample, 10)
	cfg.SnapshotInterval, cfg.DebounceInterval = 20*time.Millisecond, 10*time.Millisecond
	if cfg.IndexPath == "" {
		cfg.IndexPath = filepath.Join(t.TempDir(), "index.sqlite")
	}
	if cfg.IncrementalInterval == 0 {
		cfg.IncrementalInterval = 100 * time.Millisecond
	}
	go func() {
		done <- Run(ctx, cfg, func(context.Context) ([]Account, error) { return accounts, nil }, func(samples []Sample) {
			select {
			case batches <- samples:
			case <-ctx.Done():
			}
		})
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Errorf("Run returned %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("Run did not stop after cancellation")
		}
	})
	return batches
}

func waitForCapacity(t *testing.T, batches <-chan []Sample, want int64, accounts []Account) []Sample {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	var latest []Sample
	for {
		select {
		case latest = <-batches:
			if len(latest) != len(accounts) {
				t.Fatalf("unexpected samples: %+v", latest)
			}
			allMatch := true
			for i, sample := range latest {
				if sample.UID != accounts[i].UID || sample.HomePath != accounts[i].HomePath {
					t.Fatalf("unexpected sample: %+v", sample)
				}
				allMatch = allMatch && sample.UsedBytes == want
			}
			if allMatch {
				return latest
			}
		case <-deadline.C:
			t.Fatalf("latest samples were %+v, want each to report %d bytes", latest, want)
		}
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func allocated(t *testing.T, paths ...string) int64 {
	t.Helper()
	var bytes int64
	for _, path := range paths {
		var stat unix.Stat_t
		must(t, unix.Lstat(path, &stat))
		bytes += stat.Blocks * 512
	}
	return bytes
}

func TestRunPersistsIndexAndReportsActualScanTime(t *testing.T) {
	home := t.TempDir()
	file := filepath.Join(home, "file")
	must(t, os.WriteFile(file, make([]byte, 8192), 0600))
	indexPath := filepath.Join(t.TempDir(), "capacity.sqlite")
	users := []Account{{UID: 1000, HomePath: home}}
	batches := startTestCollector(t, Config{IndexPath: indexPath, IncrementalInterval: 300 * time.Millisecond}, users)
	first := waitForCapacity(t, batches, allocated(t, home, file), users)
	if _, err := os.Stat(indexPath); err != nil {
		t.Fatalf("index not persisted: %v", err)
	}
	if first[0].Timestamp.IsZero() {
		t.Fatal("missing scan timestamp")
	}
	must(t, os.WriteFile(file, make([]byte, 32768), 0600))
	updated := waitForCapacity(t, batches, allocated(t, home, file), users)
	if !updated[0].Timestamp.After(first[0].Timestamp) {
		t.Fatalf("update timestamp did not advance: %+v", updated)
	}
}

func TestRunExcludesItsOwnIndexFiles(t *testing.T) {
	home := t.TempDir()
	indexDir := filepath.Join(home, "index")
	must(t, os.Mkdir(indexDir, 0700))
	file := filepath.Join(home, "file")
	must(t, os.WriteFile(file, make([]byte, 8192), 0600))
	users := []Account{{UID: 1000, HomePath: home}}
	batches := startTestCollector(t, Config{IndexPath: filepath.Join(indexDir, "disk.sqlite")}, users)
	waitForCapacity(t, batches, allocated(t, home, indexDir, file), users)
}

func TestRunRescansChangesMadeWhileStopped(t *testing.T) {
	home := t.TempDir()
	stable := filepath.Join(home, "stable")
	grown := filepath.Join(home, "grown")
	alias := filepath.Join(home, "alias")
	removed := filepath.Join(home, "removed")
	removedFile := filepath.Join(removed, "file")
	added := filepath.Join(home, "added")
	must(t, os.WriteFile(stable, make([]byte, 8192), 0600))
	must(t, os.WriteFile(grown, make([]byte, 8192), 0600))
	must(t, os.Link(grown, alias))
	must(t, os.Mkdir(removed, 0700))
	must(t, os.WriteFile(removedFile, make([]byte, 8192), 0600))
	indexPath := filepath.Join(t.TempDir(), "index.sqlite")
	account := Account{UID: 1000, HomePath: home}
	collectOnce := func(want int64) {
		t.Helper()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		batches := make(chan []Sample, 1)
		done := make(chan error, 1)
		go func() {
			done <- Run(ctx, Config{IndexPath: indexPath}, func(context.Context) ([]Account, error) {
				return []Account{account}, nil
			}, func(samples []Sample) { batches <- samples })
		}()
		waitForCapacity(t, batches, want, []Account{account})
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatalf("Run returned %v", err)
		}
	}
	collectOnce(allocated(t, home, stable, grown, removed, removedFile))
	index, err := openPersistentIndex(indexPath)
	must(t, err)
	defer index.Close()
	_, err = index.db.Exec(`
		CREATE TABLE changed_paths (operation TEXT, path BLOB);
		CREATE TRIGGER log_insert AFTER INSERT ON entries BEGIN
			INSERT INTO changed_paths VALUES ('insert', NEW.path);
		END;
		CREATE TRIGGER log_update AFTER UPDATE ON entries BEGIN
			INSERT INTO changed_paths VALUES ('update', NEW.path);
		END;
		CREATE TRIGGER log_delete AFTER DELETE ON entries BEGIN
			INSERT INTO changed_paths VALUES ('delete', OLD.path);
		END;
	`)
	must(t, err)

	must(t, os.WriteFile(grown, make([]byte, 32768), 0600))
	must(t, os.Rename(removedFile, added))
	must(t, os.Remove(removed))
	collectOnce(allocated(t, home, stable, grown, added))

	rows, err := index.db.Query(`SELECT operation, path FROM changed_paths WHERE path != x'2e' ORDER BY operation, path`)
	must(t, err)
	defer rows.Close()
	var changes []string
	for rows.Next() {
		var operation, path string
		must(t, rows.Scan(&operation, &path))
		changes = append(changes, operation+" "+path)
	}
	must(t, rows.Err())
	const want = "delete removed, delete removed/file, insert added, update alias, update grown"
	if got := strings.Join(changes, ", "); got != want {
		t.Fatalf("index writes on restart = %s, want %s", got, want)
	}
}

func TestLargeHomeResourceUsage(t *testing.T) {
	if os.Getenv("ICPS_DISK_PERF_TEST") != "1" {
		t.Skip("set ICPS_DISK_PERF_TEST=1 for the large-home test")
	}
	home := t.TempDir()
	for directory := 0; directory < 100; directory++ {
		path := filepath.Join(home, fmt.Sprintf("dir-%03d", directory))
		must(t, os.Mkdir(path, 0700))
		for file := 0; file < 200; file++ {
			must(t, os.WriteFile(filepath.Join(path, fmt.Sprintf("file-%03d", file)), []byte("x"), 0600))
		}
	}
	output, err := exec.Command("du", "-s", "-B1", "--one-file-system", home).Output()
	must(t, err)
	want, err := strconv.ParseInt(strings.Fields(string(output))[0], 10, 64)
	must(t, err)
	indexPath := filepath.Join(t.TempDir(), "index.sqlite")
	users := []Account{{UID: 1000, HomePath: home}}
	started := time.Now()
	batches := startTestCollector(t, Config{IndexPath: indexPath, IncrementalInterval: time.Second}, users)
	select {
	case samples := <-batches:
		if len(samples) != 1 || samples[0].UsedBytes != want {
			t.Fatalf("capacity = %+v, du = %d", samples, want)
		}
	case <-time.After(45 * time.Second):
		t.Fatal("large-home scan did not finish within 45 seconds")
	}
	status, err := os.ReadFile("/proc/self/status")
	must(t, err)
	for _, line := range strings.Split(string(status), "\n") {
		if strings.HasPrefix(line, "VmRSS:") || strings.HasPrefix(line, "VmHWM:") {
			t.Log(line)
		}
	}
	watchCount := 0
	descriptors, err := os.ReadDir("/proc/self/fdinfo")
	must(t, err)
	for _, descriptor := range descriptors {
		info, readErr := os.ReadFile(filepath.Join("/proc/self/fdinfo", descriptor.Name()))
		if readErr == nil {
			watchCount += strings.Count(string(info), "inotify wd:")
		}
	}
	t.Logf("inotify watches=%d", watchCount)
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if info, err := os.Stat(indexPath + suffix); err == nil {
			t.Logf("index%s bytes=%d", suffix, info.Size())
		}
	}
	t.Logf("initial scan duration=%s, files=20000, directories=101, allocated=%d", time.Since(started), want)
	file := filepath.Join(home, "dir-000", "file-000")
	must(t, os.WriteFile(file, make([]byte, 16384), 0600))
	output, err = exec.Command("du", "-s", "-B1", "--one-file-system", home).Output()
	must(t, err)
	want, err = strconv.ParseInt(strings.Fields(string(output))[0], 10, 64)
	must(t, err)
	started = time.Now()
	waitForCapacity(t, batches, want, users)
	t.Logf("incremental update duration including scheduling=%s, allocated=%d", time.Since(started), want)
}

func TestRealHomeResourceUsage(t *testing.T) {
	home := os.Getenv("ICPS_DISK_REAL_HOME")
	if home == "" {
		t.Skip("set ICPS_DISK_REAL_HOME for a read-only home scan")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	indexPath := filepath.Join(t.TempDir(), "index.sqlite")
	results := make(chan []Sample, 1)
	done := make(chan error, 1)
	started := time.Now()
	go func() {
		done <- Run(ctx, Config{IndexPath: indexPath}, func(context.Context) ([]Account, error) {
			return []Account{{UID: 1000, HomePath: home}}, nil
		}, func(samples []Sample) { results <- samples })
	}()
	select {
	case samples := <-results:
		status, err := os.ReadFile("/proc/self/status")
		must(t, err)
		for _, line := range strings.Split(string(status), "\n") {
			if strings.HasPrefix(line, "VmRSS:") || strings.HasPrefix(line, "VmHWM:") {
				t.Log(line)
			}
		}
		descriptors, err := os.ReadDir("/proc/self/fdinfo")
		must(t, err)
		watches := 0
		for _, descriptor := range descriptors {
			info, readErr := os.ReadFile(filepath.Join("/proc/self/fdinfo", descriptor.Name()))
			if readErr == nil {
				watches += strings.Count(string(info), "inotify wd:")
			}
		}
		for _, suffix := range []string{"", "-wal", "-shm"} {
			if info, statErr := os.Stat(indexPath + suffix); statErr == nil {
				t.Logf("index%s bytes=%d", suffix, info.Size())
			}
		}
		ioStats, err := os.ReadFile("/proc/self/io")
		must(t, err)
		t.Logf("watches=%d duration=%s samples=%+v io=\n%s", watches, time.Since(started), samples, ioStats)
	case err := <-done:
		t.Fatalf("collector stopped before reporting: %v", err)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("collector stopped: %v", err)
	}
}
