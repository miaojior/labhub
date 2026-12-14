package config

import (
	"errors"
	"fmt"
	"math"
	"net"
	"time"

	configfile "icps-labhub/internal/config"
)

type Retention struct {
	DetailDays int `yaml:"detail_days"`
	HourlyDays int `yaml:"hourly_days"`
}

type Config struct {
	HTTPListen      string              `yaml:"http_listen"`
	GRPCListen      string              `yaml:"grpc_listen"`
	ClientSecret    string              `yaml:"client_secret"`
	TLSCert         string              `yaml:"tls_cert"`
	TLSKey          string              `yaml:"tls_key"`
	DatabaseURL     string              `yaml:"database_url"`
	MaxConnections  int32               `yaml:"max_connections"`
	MaxBatchBytes   int                 `yaml:"max_batch_bytes"`
	QueryTimeout    configfile.Duration `yaml:"query_timeout"`
	WriteTimeout    configfile.Duration `yaml:"write_timeout"`
	OnlineTimeout   configfile.Duration `yaml:"online_timeout"`
	CleanupInterval configfile.Duration `yaml:"cleanup_interval"`
	Timezone        string              `yaml:"timezone"`
	Network         Retention           `yaml:"network"`
	GPU             Retention           `yaml:"gpu"`
	CPU             Retention           `yaml:"cpu"`
	Disk            Retention           `yaml:"disk"`
	GPUWeights      Weights             `yaml:"gpu_weights"`
}

type Weights struct {
	Memory    float64 `yaml:"memory"`
	Core      float64 `yaml:"core"`
	Bandwidth float64 `yaml:"bandwidth"`
}

func Load(path string) (Config, error) {
	cfg := Config{
		HTTPListen: "127.0.0.1:8080", GRPCListen: "127.0.0.1:8443",
		Timezone: "Asia/Shanghai", MaxConnections: 12, MaxBatchBytes: 64 << 20,
		QueryTimeout: configfile.Duration(20 * time.Second), WriteTimeout: configfile.Duration(45 * time.Second),
		OnlineTimeout: configfile.Duration(150 * time.Second), CleanupInterval: configfile.Duration(24 * time.Hour),
		Network: Retention{90, 0}, GPU: Retention{90, 0}, CPU: Retention{90, 0}, Disk: Retention{90, 0},
		GPUWeights: Weights{5, 3, 2},
	}
	if err := configfile.Read(path, &cfg); err != nil {
		return cfg, err
	}
	configfile.Override(&cfg.ClientSecret, "ICPS_CLIENT_SECRET")
	configfile.Override(&cfg.DatabaseURL, "ICPS_DATABASE_URL")
	return cfg, cfg.validate()
}

func (c Config) validate() error {
	if c.ClientSecret == "" || c.DatabaseURL == "" {
		return errors.New("client_secret and database_url are required")
	}
	if (c.TLSCert == "") != (c.TLSKey == "") {
		return errors.New("tls_cert and tls_key must be configured together")
	}
	if _, err := time.LoadLocation(c.Timezone); err != nil {
		return fmt.Errorf("timezone: %w", err)
	}
	for _, addr := range []string{c.HTTPListen, c.GRPCListen} {
		if _, _, err := net.SplitHostPort(addr); err != nil {
			return err
		}
	}
	if c.HTTPListen == c.GRPCListen {
		return errors.New("HTTP and gRPC require distinct addresses")
	}
	if c.MaxConnections < 1 || c.MaxBatchBytes < 1 || c.QueryTimeout <= 0 ||
		c.WriteTimeout <= 0 || c.OnlineTimeout <= 0 || c.CleanupInterval <= 0 {
		return errors.New("connection, batch and duration limits must be positive")
	}
	for _, retention := range []Retention{c.Network, c.GPU, c.CPU, c.Disk} {
		if retention.DetailDays < 0 || retention.HourlyDays < 0 {
			return errors.New("retention days must be nonnegative")
		}
	}
	weights := c.GPUWeights
	total := weights.Memory + weights.Core + weights.Bandwidth
	if weights.Memory < 0 || weights.Core < 0 || weights.Bandwidth < 0 ||
		math.IsInf(total, 0) || math.IsNaN(total) || total == 0 {
		return errors.New("GPU weights must be finite, nonnegative and have a positive sum")
	}
	return nil
}
