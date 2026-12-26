package runtime

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"icps-labhub/agent/config"
	configfile "icps-labhub/internal/config"
	"icps-labhub/protocol"
)

type recordingTelemetry struct {
	protocol.TelemetryClient
	reported chan int64
	alerts   chan []*protocol.AgentAlert
}

func (r recordingTelemetry) Register(context.Context, *protocol.Identity, ...grpc.CallOption) (*protocol.Registration, error) {
	return &protocol.Registration{ServerId: 1, AcceptsProcessWindows: true}, nil
}

func (r recordingTelemetry) Report(_ context.Context, b *protocol.Batch, _ ...grpc.CallOption) (*protocol.Receipt, error) {
	r.reported <- b.SentAtNs
	if r.alerts != nil {
		r.alerts <- b.GetAlerts()
	}
	if b.SentAtNs == 1 {
		return nil, status.Error(codes.Unavailable, "test first report failure")
	}
	return &protocol.Receipt{AlertsAccepted: true}, nil
}

func TestFailedReportIsNotRetriedAndNextBatchIsSent(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	var worker sync.WaitGroup
	defer func() { cancel(); worker.Wait() }()
	var logs bytes.Buffer
	client := recordingTelemetry{reported: make(chan int64, 4)}
	batches := make(chan *protocol.Batch, 2)
	batches <- &protocol.Batch{SentAtNs: 1}
	batches <- &protocol.Batch{SentAtNs: 2}
	worker.Go(func() {
		config := config.Config{ClientSecret: "test-only", RequestTimeout: configfile.Duration(time.Second)}
		reportBatches(ctx, config, &protocol.Identity{}, client, batches, &alertBuffer{}, slog.New(slog.NewTextHandler(&logs, nil)))
	})
	for _, want := range []int64{1, 2} {
		select {
		case sent := <-client.reported:
			if sent != want {
				t.Fatalf("reported batch %d, want %d", sent, want)
			}
		case <-ctx.Done():
			t.Fatalf("timed out awaiting batch %d", want)
		}
	}
	cancel()
	worker.Wait()
	if !strings.Contains(logs.String(), "sent_at_ns=1") || !strings.Contains(logs.String(), "dropped") {
		t.Fatalf("failed batch log lacks timestamp or drop status: %s", logs.String())
	}
}

func TestReportKeepsAlertsUntilAcknowledged(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	var worker sync.WaitGroup
	defer func() { cancel(); worker.Wait() }()
	buffer := &alertBuffer{}
	buffer.add("disk", "inotify_watch_limit")
	client := recordingTelemetry{reported: make(chan int64, 3), alerts: make(chan []*protocol.AgentAlert, 3)}
	batches := make(chan *protocol.Batch, 3)
	worker.Go(func() {
		cfg := config.Config{RequestTimeout: configfile.Duration(time.Second)}
		reportBatches(ctx, cfg, &protocol.Identity{}, client, batches, buffer, slog.Default())
	})
	for i := range 2 {
		batches <- &protocol.Batch{SentAtNs: int64(i + 1), Alerts: buffer.snapshot(1024)}
		select {
		case got := <-client.alerts:
			if len(got) == 0 || got[0].Code != "inotify_watch_limit" {
				t.Fatalf("batch %d alerts = %v, want the disk alert", i+1, got)
			}
		case <-ctx.Done():
			t.Fatal("timed out awaiting report")
		}
	}
	cancel()
	worker.Wait()
	for _, pending := range buffer.snapshot(1024) {
		if pending.Code == "inotify_watch_limit" {
			t.Fatal("acknowledged alert remains in the buffer")
		}
	}
}
