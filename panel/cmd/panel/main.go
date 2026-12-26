package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	_ "time/tzdata"

	"github.com/gin-gonic/gin"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	_ "google.golang.org/grpc/encoding/gzip"

	"icps-labhub/panel/config"
	"icps-labhub/panel/httpapi"
	"icps-labhub/panel/rpc"
	"icps-labhub/panel/store"
	"icps-labhub/protocol"
)

func main() {
	path := flag.String("config", "panel.yaml", "path to the Panel YAML configuration")
	compact := flag.Int64("compact-details", 0, "compact legacy detail partitions for this server ID and exit")
	workers := flag.Int("compact-workers", 1, "number of days to compact concurrently")
	var level slog.Level
	flag.TextVar(&level, "log-level", slog.LevelInfo, "log level: DEBUG, INFO, WARN, or ERROR")
	flag.Parse()
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(logger)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cfg, err := config.Load(*path)
	if err == nil && *compact != 0 {
		var db *store.Store
		db, err = store.Open(ctx, cfg)
		if err == nil {
			err = db.CompactDetails(ctx, *compact, *workers)
			db.Close()
		}
	} else if err == nil {
		err = run(ctx, cfg, logger)
	}
	if err != nil {
		logger.Error("Panel stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, cfg config.Config, logger *slog.Logger) error {
	load, cancel := context.WithTimeout(ctx, cfg.WriteTimeout.Value())
	database, err := store.Open(load, cfg)
	cancel()
	if err != nil {
		return err
	}
	defer database.Close()
	gin.SetMode(gin.ReleaseMode)
	handler, err := httpapi.New(database, cfg, logger)
	if err != nil {
		return err
	}
	web := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: cfg.QueryTimeout.Value() + 5*time.Second, IdleTimeout: time.Minute}
	grpcOptions := []grpc.ServerOption{grpc.MaxRecvMsgSize(cfg.MaxBatchBytes)}
	if cfg.TLSCert != "" {
		tls, err := credentials.NewServerTLSFromFile(cfg.TLSCert, cfg.TLSKey)
		if err != nil {
			return err
		}
		grpcOptions = append(grpcOptions, grpc.Creds(tls))
	}
	grpcServer := grpc.NewServer(grpcOptions...)
	protocol.RegisterTelemetryServer(grpcServer, rpc.New(cfg.ClientSecret, database, logger, cfg.WriteTimeout.Value()))
	webListener, err := net.Listen("tcp", cfg.HTTPListen)
	if err != nil {
		return err
	}
	defer webListener.Close()
	rpcListener, err := net.Listen("tcp", cfg.GRPCListen)
	if err != nil {
		return err
	}
	defer rpcListener.Close()
	logger.Info("Panel listening", "http", webListener.Addr(), "grpc", rpcListener.Addr())
	failures := make(chan error, 2)
	go func() { failures <- web.Serve(webListener) }()
	go func() { failures <- grpcServer.Serve(rpcListener) }()
	maintenance, stopMaintenance := context.WithCancel(ctx)
	defer stopMaintenance()
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(cfg.CleanupInterval.Value())
		defer ticker.Stop()
		for {
			req, cancel := context.WithTimeout(maintenance, cfg.WriteTimeout.Value())
			err := database.Maintain(req, time.Now())
			cancel()
			if err != nil && maintenance.Err() == nil {
				logger.Error("maintain partitions", "error", err)
			}
			select {
			case <-maintenance.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	select {
	case <-ctx.Done():
	case err = <-failures:
	}
	stopMaintenance()
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	go func() { <-shutdown.Done(); grpcServer.Stop() }()
	grpcServer.GracefulStop()
	webErr := web.Shutdown(shutdown)
	<-done
	if errors.Is(err, http.ErrServerClosed) || errors.Is(err, grpc.ErrServerStopped) {
		err = nil
	}
	return errors.Join(err, webErr)
}
