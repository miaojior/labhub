package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	_ "time/tzdata"

	"icps-labhub/agent/config"
	agent "icps-labhub/agent/runtime"
)

func main() {
	path := flag.String("config", "agent.yaml", "path to the Agent YAML configuration")
	var level slog.Level
	flag.TextVar(&level, "log-level", slog.LevelInfo, "log level: DEBUG, INFO, WARN, or ERROR")
	flag.Parse()
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	cfg, err := config.Load(*path)
	if err != nil {
		logger.Error("load Agent configuration", "error", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := agent.Run(ctx, cfg, logger); err != nil {
		logger.Error("run Agent", "error", err)
		os.Exit(1)
	}
}
