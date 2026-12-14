package hardware

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type procClock struct {
	root     string
	tickRate uint64
	boot     time.Time
}

func readProcClock(root string) (procClock, error) {
	auxv, err := os.ReadFile(filepath.Join(root, "self/auxv"))
	if err != nil {
		return procClock{}, err
	}
	const atClockTick = 17
	wordSize := strconv.IntSize / 8
	readWord := func(data []byte) uint64 {
		if wordSize == 8 {
			return binary.NativeEndian.Uint64(data)
		}
		return uint64(binary.NativeEndian.Uint32(data))
	}
	var rate uint64
	for len(auxv) >= 2*wordSize {
		key := readWord(auxv)
		if key == atClockTick {
			rate = readWord(auxv[wordSize:])
			break
		}
		if key == 0 {
			break
		}
		auxv = auxv[2*wordSize:]
	}
	if rate == 0 || rate > math.MaxUint32 {
		return procClock{}, errors.New("invalid or missing AT_CLKTCK in /proc/self/auxv")
	}
	stat, err := os.ReadFile(filepath.Join(root, "stat"))
	if err != nil {
		return procClock{}, err
	}
	for line := range strings.SplitSeq(string(stat), "\n") {
		if value, ok := strings.CutPrefix(line, "btime "); ok {
			seconds, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
			if err == nil && seconds > 0 {
				return procClock{root: root, tickRate: rate, boot: time.Unix(seconds, 0).UTC()}, nil
			}
			break
		}
	}
	return procClock{}, errors.New("invalid or missing btime in /proc/stat")
}

func (c procClock) nanos(ticks uint64) uint64 {
	const nanosPerSecond = uint64(time.Second)
	return (ticks/c.tickRate)*nanosPerSecond + (ticks%c.tickRate)*nanosPerSecond/c.tickRate
}

func (c procClock) pids() ([]int, error) {
	entries, err := os.ReadDir(c.root)
	if err != nil {
		return nil, err
	}
	pids := make([]int, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			if pid, err := strconv.ParseInt(entry.Name(), 10, 32); err == nil && pid > 0 {
				pids = append(pids, int(pid))
			}
		}
	}
	return pids, nil
}

type procStat struct {
	name             string
	start, user, sys uint64
	threads          uint32
}

func readProcStat(dir string) (procStat, error) {
	data, err := os.ReadFile(filepath.Join(dir, "stat"))
	if err != nil {
		return procStat{}, err
	}
	line := string(data)
	left, right := strings.IndexByte(line, '('), strings.LastIndexByte(line, ')')
	if left == -1 || right <= left {
		return procStat{}, errors.New("malformed process stat command")
	}
	fields := strings.Fields(line[right+1:])
	// fields[0] is state, field 3 in proc_pid_stat(5).
	if len(fields) < 20 {
		return procStat{}, errors.New("incomplete process stat counters")
	}
	user, userErr := strconv.ParseUint(fields[11], 10, 64)
	sys, sysErr := strconv.ParseUint(fields[12], 10, 64)
	threads, threadErr := strconv.ParseUint(fields[17], 10, 32)
	start, startErr := strconv.ParseUint(fields[19], 10, 64)
	if err := errors.Join(userErr, sysErr, threadErr, startErr); err != nil {
		return procStat{}, fmt.Errorf("read process stat counters: %w", err)
	}
	return procStat{name: validText(line[left+1 : right]), start: start, user: user, sys: sys, threads: uint32(threads)}, nil
}

func (c procClock) identity(pid int, dir string, stat procStat) (ProcessIdentity, bool) {
	status, err := os.ReadFile(filepath.Join(dir, "status"))
	if err != nil {
		return ProcessIdentity{}, false
	}
	for line := range strings.SplitSeq(string(status), "\n") {
		uidLine, ok := strings.CutPrefix(line, "Uid:")
		if !ok {
			continue
		}
		fields := strings.Fields(uidLine)
		if len(fields) == 0 {
			return ProcessIdentity{}, false
		}
		uid, err := strconv.ParseUint(fields[0], 10, 32)
		if err != nil {
			return ProcessIdentity{}, false
		}
		exe, _ := os.Readlink(filepath.Join(dir, "exe"))
		argv, _ := os.ReadFile(filepath.Join(dir, "cmdline"))
		cmdline := strings.ReplaceAll(strings.TrimSuffix(string(argv), "\x00"), "\x00", " ")
		return ProcessIdentity{
			UID: uint32(uid), PID: pid, ProcessStartTime: c.boot.Add(time.Duration(c.nanos(stat.start))),
			Name: stat.name, Exe: validText(exe), Cmdline: validText(cmdline),
		}, true
	}
	return ProcessIdentity{}, false
}

func (c procClock) processDir(pid int) string {
	return filepath.Join(c.root, strconv.Itoa(pid))
}

func validText(value string) string {
	return strings.ToValidUTF8(strings.ReplaceAll(value, "\x00", "�"), "�")
}
