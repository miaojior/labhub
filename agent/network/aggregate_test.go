package network

import (
	"math"
	"reflect"
	"testing"
	"time"
)

func TestAggregatesOnlyMatchingConnectionAndProcessInWindow(t *testing.T) {
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	first := time.Date(2026, 12, 2, 12, 0, 40, 0, loc)
	second := first.Add(10 * time.Second)
	a := newAggregator(10 * time.Second)

	owner := Sample{
		Timestamp: first, UID: 99, PID: 21, PPID: 10, GPPID: 1,
		Family: 10, Protocol: 6, LAddr: "::1", RAddr: "::ffff:192.0.2.10",
		LPort: 4096, RPort: 443, NetNS: 17, Name: "test", PName: "shell",
		SendBytes: 10, SendOps: 1,
	}
	repeat := owner
	repeat.SendBytes, repeat.SendOps, repeat.RecvBytes, repeat.RecvOps = 0, 0, 5, 2
	root := owner
	root.UID = 0
	parent := owner
	parent.PName = "worker"
	peer := owner
	peer.RPort = 444
	later := owner
	later.Timestamp = second

	for _, sample := range []Sample{owner, repeat, root, parent, peer, later} {
		if err := a.add(sample, [3]uint64{3, 2, 1}); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.add(owner, [3]uint64{4, 2, 1}); err != nil {
		t.Fatal(err)
	}

	if got := a.flush(second.Add(-time.Nanosecond), false); len(got) != 0 {
		t.Fatalf("open window emitted early: %v", got)
	}
	want := owner
	want.RecvBytes, want.RecvOps = 5, 2
	got := a.flush(second, false)
	if len(got) != 5 {
		t.Fatalf("got %d connection records, want 5: %v", len(got), got)
	}
	found := false
	for _, sample := range got {
		if sample == want {
			found = true
			if sample.Events() != 3 {
				t.Fatalf("got %d operations, want 3", sample.Events())
			}
		}
	}
	if !found {
		t.Fatalf("combined result missing: %v", got)
	}
	if got := a.flush(second, true); !reflect.DeepEqual(got, []Sample{later}) {
		t.Fatalf("final drain got %v, want the next window", got)
	}
}

func TestAggregateRejectsOverflowWithoutChangingExistingCounts(t *testing.T) {
	a := newAggregator(time.Second)
	sample := Sample{Timestamp: time.Unix(123, 0), SendBytes: math.MaxInt64, SendOps: 1}
	if err := a.add(sample, [3]uint64{}); err != nil {
		t.Fatal(err)
	}
	if err := a.add(Sample{Timestamp: sample.Timestamp, SendBytes: 1, RecvBytes: 1}, [3]uint64{}); err == nil {
		t.Fatal("accepted a count exceeding PostgreSQL BIGINT")
	}
	if got := a.flush(time.Time{}, true); !reflect.DeepEqual(got, []Sample{sample}) {
		t.Fatalf("overflow changed existing counts: %v", got)
	}
}

func TestWindowEndAtLocalMidnight(t *testing.T) {
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	start := time.Date(2026, 12, 2, 23, 59, 54, 0, loc)
	want := time.Date(2026, 12, 3, 0, 0, 0, 0, loc)
	if got := windowEnd(start, 7*time.Second); !got.Equal(want) {
		t.Fatalf("nonstandard window ends at %s, want %s", got, want)
	}
}

func TestEndpointKeepsMappedIPv6AndDistinguishesUnknownPeer(t *testing.T) {
	v4 := [16]byte{192, 0, 2, 1}
	mapped := [16]byte{10: 255, 11: 255, 12: 192, 13: 0, 14: 2, 15: 1}
	for _, tt := range []struct {
		family uint16
		addr   [16]byte
		known  bool
		want   string
	}{
		{2, v4, true, "192.0.2.1"},
		{10, mapped, true, "::ffff:192.0.2.1"},
		{10, [16]byte{}, false, ""},
		{2, [16]byte{}, true, "0.0.0.0"},
	} {
		if got := endpointText(endpointAddr(tt.family, tt.addr, tt.known)); got != tt.want {
			t.Errorf("endpoint(%d, %v, %t) = %q, want %q", tt.family, tt.addr, tt.known, got, tt.want)
		}
	}
}
