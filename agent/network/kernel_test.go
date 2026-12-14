package network

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"

	"github.com/cilium/ebpf"
)

func TestEmbeddedObjectMatchesCollector(t *testing.T) {
	spec, err := ebpf.LoadCollectionSpecFromReader(bytes.NewReader(socketObject))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"send_v4", "send_v6", "recv_v4", "recv_v6", "recv_common", "send_page", "recv_splice", "recv_mptcp_splice"} {
		program := spec.Programs[name]
		if program == nil || program.Type != ebpf.Tracing || program.AttachType != ebpf.AttachTraceFExit {
			t.Fatalf("missing fexit program %s", name)
		}
	}
	m := spec.Maps["connections"]
	if m == nil || m.Type != ebpf.Hash || int(m.KeySize) != binary.Size(kernelConnection{}) ||
		int(m.ValueSize) != binary.Size(counters{}) {
		t.Fatalf("incompatible connections map: %v", m)
	}
	m = spec.Maps["clock_calibration"]
	if m == nil || m.Type != ebpf.Array || int(m.ValueSize) != binary.Size(kernelClock{}) {
		t.Fatalf("incompatible clock map: %v", m)
	}
}

func TestEmbeddedDomainProbeSupportsBothRegisterLayouts(t *testing.T) {
	spec, err := ebpf.LoadCollectionSpecFromReader(bytes.NewReader(domainObject))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"domain_enter", "domain_return"} {
		if p := spec.Programs[name]; p == nil || p.Type != ebpf.Kprobe {
			t.Fatalf("missing getaddrinfo program %s", name)
		}
	}
	if m := spec.Maps["domain_events"]; m == nil || m.Type != ebpf.RingBuf {
		t.Fatalf("domain probes cannot publish their results: %v", m)
	}
	if !spec.Variables["arm64_regs"].Constant() {
		t.Fatal("getaddrinfo register layout must be set before loading")
	}
}

func TestProcMetadataParsesStartTicksAndCompleteArgumentList(t *testing.T) {
	stat := "42 (a name with ) punctuation) S " + strings.Repeat("0 ", 18) + "1234 0"
	if got, ok := procStart([]byte(stat)); !ok || got != 1234 {
		t.Fatalf("got (%d, %t), want (1234, true)", got, ok)
	}
	if got, ok := procStart([]byte("42 (a name) S")); ok {
		t.Fatalf("truncated stat returned %d", got)
	}
	args := []byte("script\x00arg with spaces\x00\x00")
	if got := commandLine(args); got != "script arg with spaces " {
		t.Fatalf("got %q, want the full argument list", got)
	}
}
