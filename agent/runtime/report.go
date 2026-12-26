package runtime

import (
	"context"
	"crypto/tls"
	"errors"
	"log/slog"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding/gzip"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"icps-labhub/agent/config"
	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

func dial(c config.Config) (*grpc.ClientConn, error) {
	var transport credentials.TransportCredentials = insecure.NewCredentials()
	if c.TLS && c.TLSCA == "" {
		transport = credentials.NewTLS(&tls.Config{ServerName: c.TLSServerName, MinVersion: tls.VersionTLS12})
	} else if c.TLS {
		var err error
		transport, err = credentials.NewClientTLSFromFile(c.TLSCA, c.TLSServerName)
		if err != nil {
			return nil, err
		}
	}
	options := []grpc.CallOption{grpc.MaxCallSendMsgSize(c.MaxBatchBytes)}
	if c.Gzip {
		options = append(options, grpc.UseCompressor(gzip.Name))
	}
	return grpc.NewClient(c.PanelAddress, grpc.WithTransportCredentials(transport), grpc.WithDisableRetry(), grpc.WithDefaultCallOptions(options...))
}

func reportBatches(ctx context.Context, cfg config.Config, identity *protocol.Identity, client protocol.TelemetryClient, batches <-chan *protocol.Batch, alerts *alertBuffer, logger *slog.Logger) {
	registered := false
	withTimeout := func() (context.Context, context.CancelFunc) {
		request := metadata.AppendToOutgoingContext(ctx, "client-secret", cfg.ClientSecret)
		return context.WithTimeout(request, cfg.RequestTimeout.Value())
	}
	register := func() error {
		req, cancel := withTimeout()
		defer cancel()
		response, err := client.Register(req, identity)
		if err == nil && response.GetServerId() <= 0 {
			err = errors.New("Panel returned no server ID")
		}
		if err == nil && !response.GetAcceptsProcessWindows() {
			err = errors.New("upgrade Panel before reporting windowed samples")
		}
		registered = err == nil
		return err
	}
	if err := register(); err != nil && ctx.Err() == nil {
		alerts.add("reporting", alert.ReportFailed)
		logger.Warn("agent registration pending", "error", err)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case batch := <-batches:
			if !registered {
				if err := register(); err != nil {
					if ctx.Err() == nil {
						alerts.add("reporting", alert.ReportFailed)
						logger.Warn("register Agent; dropped remote batch", "sent_at_ns", batch.SentAtNs, "error", err)
					}
					continue
				}
			}
			req, cancel := withTimeout()
			receipt, err := client.Report(req, batch)
			cancel()
			if err != nil && ctx.Err() == nil {
				alerts.add("reporting", alert.ReportFailed)
				registered = status.Code(err) != codes.FailedPrecondition
				logger.Warn("send batch failed; dropped remote batch", "sent_at_ns", batch.SentAtNs, "error", err)
			} else if err == nil {
				if receipt.GetAlertsAccepted() {
					alerts.acknowledge(batch.Alerts)
				}
				logger.Debug("batch reported", "sent_at_ns", batch.SentAtNs, "network", len(batch.Network), "gpu_minutes", len(batch.Gpu), "cpu_hosts", len(batch.CpuHosts), "cpu_users", len(batch.CpuUsers), "cpu_processes", len(batch.CpuProcesses), "disk", len(batch.Disk), "filesystem_mounts", len(batch.GetFilesystems().GetMounts()))
			}
		}
	}
}
