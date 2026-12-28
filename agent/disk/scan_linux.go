package disk

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"

	"icps-labhub/internal/alert"
)

const dirFlags = unix.O_PATH | unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_CLOEXEC

// Resolve the physical home separately. Opening each component ensures that a
// renamed ancestor cannot redirect this scan through a newly installed symlink.
func openHome(path string) (int, error) {
	fd, err := unix.Open("/", dirFlags, 0)
	if err != nil {
		return -1, err
	}
	for part := range strings.SplitSeq(strings.TrimPrefix(path, "/"), "/") {
		child, err := unix.Openat(fd, part, dirFlags, 0)
		_ = unix.Close(fd)
		if err != nil {
			return -1, err
		}
		fd = child
	}
	return fd, nil
}

type fileStatus struct {
	id    inode
	bytes int64
	mount uint64 // Zero means the kernel did not supply a mount ID.
	isDir bool
}

func readStatus(fd int, name string) (fileStatus, error) {
	var statx unix.Statx_t
	err := unix.Statx(fd, name, unix.AT_SYMLINK_NOFOLLOW, unix.STATX_BASIC_STATS|unix.STATX_MNT_ID, &statx)
	if err == nil {
		return fileStatus{
			id:    inode{unix.Mkdev(statx.Dev_major, statx.Dev_minor), statx.Ino},
			bytes: int64(statx.Blocks) * 512,
			mount: statx.Mnt_id,
			isDir: statx.Mode&unix.S_IFMT == unix.S_IFDIR,
		}, nil
	}
	if !errors.Is(err, unix.ENOSYS) && !errors.Is(err, unix.EINVAL) && !errors.Is(err, unix.EPERM) {
		return fileStatus{}, err
	}
	var stat unix.Stat_t
	if err := unix.Fstatat(fd, name, &stat, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return fileStatus{}, err
	}
	return fileStatus{
		id: inode{stat.Dev, stat.Ino}, bytes: stat.Blocks * 512,
		isDir: stat.Mode&unix.S_IFMT == unix.S_IFDIR,
	}, nil
}

func mountPoints() (map[string]struct{}, error) {
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	paths := make(map[string]struct{})
	unescape := strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		fields := strings.SplitN(lines.Text(), " ", 6)
		if len(fields) < 5 {
			return nil, errors.New("invalid /proc/self/mountinfo entry")
		}
		paths[unescape.Replace(fields[4])] = struct{}{}
	}
	return paths, lines.Err()
}

type scanner struct {
	ctx        context.Context
	home       string
	root       fileStatus
	watcher    *watcher
	watchError error
	mounts     map[string]struct{}
	progress   *scanProgress
	entries    int
}

func (s *scanner) status(parentFD int, name, relative string) (fileStatus, bool, error) {
	if s.watcher.ignored[filepath.Join(s.home, relative)] {
		return fileStatus{}, false, nil
	}
	value, err := readStatus(parentFD, name)
	if errors.Is(err, unix.ENOENT) {
		return fileStatus{}, false, nil
	}
	if err != nil {
		return fileStatus{}, false, fmt.Errorf("stat %q: %w", relative, err)
	}
	if value.id.device != s.root.id.device {
		return fileStatus{}, false, nil
	}
	if relative != "." {
		if s.root.mount != 0 && value.mount != 0 {
			return value, value.mount == s.root.mount, nil
		}
		if s.mounts == nil {
			s.mounts, err = mountPoints()
			if err != nil {
				return fileStatus{}, false, fmt.Errorf("read mount boundaries: %w", err)
			}
		}
		if _, mounted := s.mounts[filepath.Join(s.home, relative)]; mounted {
			return fileStatus{}, false, nil
		}
	}
	return value, true, nil
}

// scanEntry records one entry and recursively visits directories. Open file
// descriptors and a small directory batch bound memory independently of the
// number of files. The caller owns the transaction and rolls it back on error.
func (s *scanner) scanEntry(tx *indexTransaction, parentFD int, name, relative string) error {
	if s.progress != nil && s.entries%256 == 0 {
		s.progress.update("walk", filepath.Dir(relative), s.entries)
	}
	s.entries++
	if err := s.ctx.Err(); err != nil {
		return err
	}
	value, present, err := s.status(parentFD, name, relative)
	if err != nil || !present {
		return err
	}
	if !value.isDir {
		return tx.put(s.home, relative, value.id, value.bytes)
	}
	fd, err := unix.Openat(parentFD, name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("open %q: %w", relative, err)
	}
	f := os.NewFile(uintptr(fd), relative)
	defer f.Close()
	opened, present, err := s.status(fd, ".", relative)
	if err != nil {
		return err
	}
	if !present || opened.id != value.id {
		return fmt.Errorf("directory %q changed during scan", relative)
	}
	if err := s.watcher.add(watchTarget{s.home, relative}, fd); err != nil && s.watchError == nil {
		s.watchError = err
		if errors.Is(err, unix.ENOSPC) {
			s.watcher.reportIssue(alert.InotifyWatchLimit)
		} else {
			s.watcher.reportIssue(alert.InotifyIncomplete)
		}
	}
	for {
		names, listErr := f.Readdirnames(128)
		for _, child := range names {
			if err := s.scanEntry(tx, fd, child, filepath.Join(relative, child)); err != nil {
				return err
			}
		}
		if errors.Is(listErr, io.EOF) {
			break
		}
		if listErr != nil {
			return fmt.Errorf("read %q: %w", relative, listErr)
		}
	}
	value, err = readStatus(fd, ".")
	if err != nil {
		return err
	}
	return tx.put(s.home, relative, value.id, value.bytes)
}

// openParent returns a checked parent fd and the relative path to reconcile.
// If an ancestor vanished, reconcile that component from its still-open parent.
// Keep symlink, mount boundary and other lookup failures fatal.
func (s *scanner) openParent(rootFD int, relative string) (int, string, error) {
	parent := filepath.Dir(relative)
	fd, err := unix.Dup(rootFD)
	if err != nil {
		return -1, "", err
	}
	if parent == "." {
		return fd, relative, nil
	}
	current := "."
	for _, part := range strings.Split(parent, "/") {
		current = filepath.Join(current, part)
		next, openErr := unix.Openat(fd, part, dirFlags, 0)
		if errors.Is(openErr, unix.ENOENT) {
			return fd, current, nil
		}
		unix.Close(fd)
		if openErr != nil {
			return -1, current, fmt.Errorf("open parent: %w", openErr)
		}
		fd = next
		// Check every component so an intermediate mount cannot be crossed.
		info, present, statusErr := s.status(fd, ".", current)
		if statusErr != nil || !present || !info.isDir {
			unix.Close(fd)
			if statusErr == nil {
				statusErr = fmt.Errorf("invalid parent %q", current)
			}
			return -1, current, statusErr
		}
	}
	return fd, relative, nil
}

// scanShallow refreshes sibling metadata to catch writes through hard links
// outside the watched tree when some other event marked this directory dirty.
func (s *scanner) scanShallow(tx *indexTransaction, dirFD int, relative string) error {
	indexed, err := tx.directChildren(s.home, relative)
	if err != nil {
		return err
	}
	fd, err := unix.Openat(dirFD, ".", unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), relative)
	defer f.Close()
	value, err := readStatus(fd, ".")
	if err != nil {
		return err
	}
	if err := tx.put(s.home, relative, value.id, value.bytes); err != nil {
		return err
	}
	for {
		names, listErr := f.Readdirnames(128)
		for _, name := range names {
			path := filepath.Join(relative, name)
			info, present, err := s.status(fd, name, path)
			if err != nil {
				return err
			}
			oldID, existed := indexed[path]
			delete(indexed, path)
			if !present {
				if existed {
					s.watcher.discardPath(s.home, path)
					if err := tx.removeTree(s.home, path); err != nil {
						return err
					}
				}
				continue
			}
			if existed && oldID != info.id {
				s.watcher.discardPath(s.home, path)
				if err := tx.removeTree(s.home, path); err != nil {
					return err
				}
				existed = false
			}
			if info.isDir && !existed {
				if err := s.scanEntry(tx, fd, name, path); err != nil {
					return err
				}
			} else if err := tx.put(s.home, path, info.id, info.bytes); err != nil {
				return err
			}
		}
		if errors.Is(listErr, io.EOF) {
			for path := range indexed {
				s.watcher.discardPath(s.home, path)
				if err := tx.removeTree(s.home, path); err != nil {
					return err
				}
			}
			return nil
		}
		if listErr != nil {
			return listErr
		}
	}
}
