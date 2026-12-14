//go:build linux && (amd64 || arm64)

package network

import (
	"net"
	"net/netip"
	"os"
	"os/exec"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func TestLinuxDomainProbes(t *testing.T) {
	if os.Getenv("ICPS_TEST_EBPF") != "1" {
		t.Skip("requires a Linux test host with glibc and eBPF tracing permission")
	}
	domains := newDomainResolver(512, 1)
	probes, err := startDomainProbes(domains)
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command("getent", "ahostsv4", "localhost")
	output, err := command.CombinedOutput()
	probes.close()
	if err != nil {
		t.Fatalf("getent ahostsv4 localhost: %v: %s", err, output)
	}
	batch := []Sample{{RAddr: "127.0.0.1"}}
	domains.enrich(batch)
	if batch[0].Domain != "localhost" {
		t.Fatalf("getaddrinfo did not associate localhost with 127.0.0.1: %+v", batch)
	}
}

// Exercise the real hooks on a Linux test host where tracing is authorized.
func TestLinuxSocketProbes(t *testing.T) {
	if os.Getenv("ICPS_TEST_EBPF") != "1" {
		t.Skip("requires a Linux test host with kernel BTF and eBPF tracing permission")
	}
	cfg := Config{MapCapacity: 8192, PollInterval: time.Second}
	if err := cfg.setDefaults(); err != nil {
		t.Fatal(err)
	}
	probes, err := loadProbes(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer probes.collection.Close()
	defer probes.detach()

	v4 := udpLoopback(t, "udp4", net.IPv4(127, 0, 0, 1))
	v6 := udpLoopback(t, "udp6", net.IPv6loopback)
	v6peer := udpLoopback(t, "udp6", net.IPv6loopback)
	dual := udpLoopback(t, "udp", net.IPv6unspecified)
	raw, err := dual.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		var only int
		only, sockErr = unix.GetsockoptInt(int(fd), unix.IPPROTO_IPV6, unix.IPV6_V6ONLY)
		if sockErr == nil && only != 0 {
			sockErr = unix.EAFNOSUPPORT
		}
	}); err != nil {
		t.Fatal(err)
	}
	if sockErr != nil {
		t.Fatalf("test needs a dual-stack socket: %v", sockErr)
	}

	exchangeDatagrams(t, dual, v4, "dual-stack send", "v4 response")
	exchangeDatagrams(t, v6, v6peer, "IPv6 send", "IPv6 response")

	proc, err := os.OpenRoot("/proc")
	if err != nil {
		t.Fatal(err)
	}
	defer proc.Close()
	probes.detach()
	var samples []Sample
	err = probes.collect(proc, cfg, nil, newAggregator(cfg.AggregationInterval), func(batch []Sample) {
		samples = append(samples, batch...)
	}, true)
	if err != nil {
		t.Fatal(err)
	}

	for _, want := range []struct {
		local, peer *net.UDPConn
		family      uint16
		remote      string
		sendBytes   uint64
		recvBytes   uint64
	}{
		{dual, v4, 10, "::ffff:127.0.0.1", 15, 11},
		{v4, dual, 2, "127.0.0.1", 11, 15},
		{v6, v6peer, 10, "::1", 9, 13},
	} {
		var total counters
		localPort := uint16(want.local.LocalAddr().(*net.UDPAddr).Port)
		peerPort := uint16(want.peer.LocalAddr().(*net.UDPAddr).Port)
		for _, sample := range samples {
			if sample.PID != uint32(os.Getpid()) || sample.UID != uint32(os.Getuid()) ||
				sample.Family != want.family || sample.Protocol != 17 ||
				sample.LPort != localPort || sample.RPort != peerPort || sample.RAddr != want.remote {
				continue
			}
			if sample.Name == "" || sample.Exe == "" || sample.Cmdline == "" ||
				sample.PPID == 0 || sample.NetNS == 0 || sample.Timestamp.Second()%10 != 0 {
				t.Fatalf("incomplete packet owner or misaligned timestamp: %+v", sample)
			}
			if _, err := netip.ParseAddr(sample.LAddr); err != nil {
				t.Fatalf("invalid local address %q", sample.LAddr)
			}
			total.SendBytes += sample.SendBytes
			total.RecvBytes += sample.RecvBytes
			total.SendOps += sample.SendOps
			total.RecvOps += sample.RecvOps
		}
		if expected := (counters{want.sendBytes, want.recvBytes, 1, 1}); total != expected {
			t.Errorf("UDP from local port %d to %s:%d: got %+v, want %+v, collected %+v", localPort, want.remote, peerPort, total, expected, samples)
		}
	}
}

func udpLoopback(t *testing.T, network string, ip net.IP) *net.UDPConn {
	t.Helper()
	conn, err := net.ListenUDP(network, &net.UDPAddr{IP: ip})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	if err := conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	return conn
}

func exchangeDatagrams(t *testing.T, a, b *net.UDPConn, request, reply string) {
	t.Helper()
	if _, err := a.WriteToUDP([]byte(request), b.LocalAddr().(*net.UDPAddr)); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 64)
	n, peer, err := b.ReadFromUDP(buf)
	if err != nil || string(buf[:n]) != request {
		t.Fatalf("read UDP request: got %q, %v", buf[:n], err)
	}
	if _, err := b.WriteToUDP([]byte(reply), peer); err != nil {
		t.Fatal(err)
	}
	n, _, err = a.ReadFromUDP(buf)
	if err != nil || string(buf[:n]) != reply {
		t.Fatalf("read UDP reply: got %q, %v", buf[:n], err)
	}
}
