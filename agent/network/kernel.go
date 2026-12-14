package network

import (
	_ "embed"
	"os"
	"strconv"
	"strings"
	"time"
)

//go:embed sockets_bpfel.o
var socketObject []byte

//go:embed domains_bpfel.o
var domainObject []byte

type kernelProcess struct {
	Birth uint64
	PID   uint32
	Name  [16]byte
	_     uint32
}

type kernelConnection struct {
	Slice       uint64
	WindowStart uint64
	Process     [3]kernelProcess
	UID         uint32
	NetNS       uint32
	Family      uint16
	Protocol    uint16
	LPort       uint16
	RPort       uint16
	Local       [16]byte
	Remote      [16]byte
	RemoteKnown uint8
	_           [7]byte
}

type kernelClock struct {
	Offset     uint64
	ZoneOffset int64
}

type program struct {
	name, exe, cmdline string
}

func readProgram(proc *os.Root, id kernelProcess) program {
	result := program{name: validText(strings.TrimRight(string(id.Name[:]), "\x00"))}
	if id.PID == 0 || id.Birth == 0 {
		return result
	}
	pid, err := proc.OpenRoot(strconv.FormatUint(uint64(id.PID), 10))
	if err != nil {
		return result
	}
	defer pid.Close()
	stat, err := pid.ReadFile("stat")
	if err != nil {
		return result
	}
	// /proc exports start_boottime in USER_HZ ticks (100 Hz on both
	// supported architectures). A mismatching PID refers to another task.
	const nanosPerUserTick = uint64(time.Second) / 100
	if start, ok := procStart(stat); !ok || start != id.Birth/nanosPerUserTick {
		return result
	}
	if exe, err := pid.Readlink("exe"); err == nil {
		result.exe = validText(exe)
	}
	if args, err := pid.ReadFile("cmdline"); err == nil {
		result.cmdline = commandLine(args)
	}
	return result
}

func procStart(stat []byte) (uint64, bool) {
	line := string(stat)
	end := strings.LastIndex(line, ") ")
	if end == -1 {
		return 0, false
	}
	fields := strings.Fields(line[end+2:])
	const startIndex = 19 // /proc/pid/stat field 22, after the PID and comm
	if len(fields) <= startIndex {
		return 0, false
	}
	start, err := strconv.ParseUint(fields[startIndex], 10, 64)
	return start, err == nil
}

func commandLine(raw []byte) string {
	return validText(strings.ReplaceAll(strings.TrimSuffix(string(raw), "\x00"), "\x00", " "))
}

func validText(value string) string {
	return strings.ToValidUTF8(strings.ReplaceAll(value, "\x00", "\uFFFD"), "\uFFFD")
}
