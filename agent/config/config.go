package config

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"gopkg.in/yaml.v3"

	"icps-labhub/internal/config"
)

type LocalStorage struct {
	Enabled         bool            `yaml:"enabled"`
	Path            string          `yaml:"path"`
	RetentionDays   int             `yaml:"retention_days"`
	CleanupInterval config.Duration `yaml:"cleanup_interval"`
}

type Config struct {
	UUID            string          `yaml:"uuid"`
	DisplayName     string          `yaml:"display_name"`
	PanelAddress    string          `yaml:"panel_address"`
	ClientSecret    string          `yaml:"client_secret"`
	TLS             bool            `yaml:"tls"`
	TLSCA           string          `yaml:"tls_ca"`
	TLSServerName   string          `yaml:"tls_server_name"`
	Gzip            bool            `yaml:"gzip"`
	Timezone        string          `yaml:"timezone"`
	ReportInterval  config.Duration `yaml:"report_interval"`
	RequestTimeout  config.Duration `yaml:"request_timeout"`
	AccountInterval config.Duration `yaml:"account_interval"`
	MaxBatchBytes   int             `yaml:"max_batch_bytes"`
	Network         struct {
		Enabled                bool            `yaml:"enabled"`
		ExcludeRemoteAddresses []string        `yaml:"exclude_remote_addresses"`
		ExcludeLocalAddresses  []string        `yaml:"exclude_local_addresses"`
		MapCapacity            uint32          `yaml:"map_capacity"`
		PollInterval           config.Duration `yaml:"poll_interval"`
		Window                 config.Duration `yaml:"window"`
	} `yaml:"network"`
	GPU struct {
		Enabled  bool            `yaml:"enabled"`
		Interval config.Duration `yaml:"interval"`
	} `yaml:"gpu"`
	CPU struct {
		Enabled     bool            `yaml:"enabled"`
		Interval    config.Duration `yaml:"interval"`
		Window      config.Duration `yaml:"window"`
		PSSInterval config.Duration `yaml:"pss_interval"`
	} `yaml:"cpu"`
	Disk struct {
		Enabled             bool            `yaml:"enabled"`
		IndexPath           string          `yaml:"index_path"`
		SnapshotInterval    config.Duration `yaml:"snapshot_interval"`
		DebounceInterval    config.Duration `yaml:"debounce_interval"`
		IncrementalInterval config.Duration `yaml:"incremental_interval"`
		FullInterval        config.Duration `yaml:"full_interval"`
		Nice                *int            `yaml:"nice"`
		IOIdle              *bool           `yaml:"io_idle"`
	} `yaml:"disk"`
	Filesystems struct {
		Enabled bool `yaml:"enabled"`
	} `yaml:"filesystems"`
	LocalStorage LocalStorage `yaml:"local_storage"`
}

func Load(path string) (Config, error) {
	cfg := Config{
		Gzip: true, Timezone: "Asia/Shanghai", MaxBatchBytes: 64 << 20,
		ReportInterval: config.Duration(time.Minute), RequestTimeout: config.Duration(45 * time.Second),
		AccountInterval: config.Duration(5 * time.Minute),
		LocalStorage:    LocalStorage{true, "./data/agent.db", 90, config.Duration(24 * time.Hour)},
	}
	cfg.Network.Enabled, cfg.GPU.Enabled, cfg.CPU.Enabled, cfg.Disk.Enabled = true, true, true, true
	cfg.Filesystems.Enabled = true
	cfg.Network.MapCapacity = 65536
	cfg.Network.PollInterval, cfg.Network.Window = config.Duration(time.Second), config.Duration(time.Minute)
	cfg.GPU.Interval = config.Duration(time.Second)
	cfg.CPU.Interval, cfg.CPU.Window, cfg.CPU.PSSInterval = config.Duration(time.Second), config.Duration(time.Minute), config.Duration(time.Minute)
	cfg.Disk.SnapshotInterval, cfg.Disk.DebounceInterval = config.Duration(time.Minute), config.Duration(2*time.Second)
	cfg.Disk.IndexPath = "./data/disk-index.sqlite"
	cfg.Disk.IncrementalInterval, cfg.Disk.FullInterval = config.Duration(time.Hour), config.Duration(7*24*time.Hour)
	if err := config.Read(path, &cfg); err != nil {
		return cfg, err
	}
	config.Override(&cfg.ClientSecret, "ICPS_CLIENT_SECRET")
	if err := cfg.validate(); err != nil {
		return cfg, err
	}
	// Existing installations may still specify the old ten-second window.
	cfg.Network.Window = max(cfg.Network.Window, config.Duration(time.Minute))
	var err error
	if cfg.UUID == "" {
		cfg.UUID, err = persistUUID(path)
	} else {
		cfg.UUID = uuid.MustParse(cfg.UUID).String()
	}
	return cfg, err
}

func (c Config) validate() error {
	if c.UUID != "" {
		id, err := uuid.Parse(c.UUID)
		if err != nil || id == uuid.Nil {
			return errors.New("uuid must be a nonzero UUID")
		}
	}
	if strings.TrimSpace(c.DisplayName) == "" || c.ClientSecret == "" {
		return errors.New("display_name and client_secret are required")
	}
	if _, _, err := net.SplitHostPort(c.PanelAddress); err != nil {
		return fmt.Errorf("panel_address: %w", err)
	}
	if !c.TLS && (c.TLSCA != "" || c.TLSServerName != "") {
		return errors.New("tls_ca and tls_server_name require tls: true")
	}
	if _, err := time.LoadLocation(c.Timezone); err != nil {
		return fmt.Errorf("timezone: %w", err)
	}
	for _, d := range []config.Duration{c.ReportInterval, c.RequestTimeout, c.AccountInterval, c.Network.PollInterval, c.Network.Window,
		c.GPU.Interval, c.CPU.Interval, c.CPU.Window, c.CPU.PSSInterval, c.Disk.SnapshotInterval,
		c.Disk.DebounceInterval, c.Disk.IncrementalInterval, c.Disk.FullInterval, c.LocalStorage.CleanupInterval} {
		if d <= 0 {
			return errors.New("intervals and timeouts must be positive")
		}
	}
	if c.CPU.Interval > c.CPU.Window || c.Network.PollInterval > c.Network.Window {
		return errors.New("polling intervals must be no longer than their aggregation windows")
	}
	if c.GPU.Interval < config.Duration(250*time.Millisecond) ||
		c.GPU.Interval > config.Duration(time.Hour) || c.CPU.PSSInterval > config.Duration(time.Hour) ||
		c.CPU.Window > config.Duration(time.Hour) || c.Network.Window > config.Duration(time.Hour) {
		return errors.New("GPU interval must be 250ms to 1h; CPU/PSS/network windows must be at most 1h")
	}
	if c.MaxBatchBytes < 1024 || c.Network.MapCapacity == 0 {
		return errors.New("max_batch_bytes must be at least 1024 and map_capacity must be positive")
	}
	if c.LocalStorage.RetentionDays < 0 || (c.LocalStorage.Enabled && c.LocalStorage.Path == "") {
		return errors.New("local_storage requires a path when enabled and nonnegative retention_days")
	}
	for _, list := range []struct {
		name      string
		addresses []string
	}{
		{"network.exclude_remote_addresses", c.Network.ExcludeRemoteAddresses},
		{"network.exclude_local_addresses", c.Network.ExcludeLocalAddresses},
	} {
		if _, err := AddressPrefixes(list.addresses); err != nil {
			return fmt.Errorf("%s: %w", list.name, err)
		}
	}
	if c.Disk.Nice != nil && (*c.Disk.Nice < 0 || *c.Disk.Nice > 19) {
		return errors.New("disk.nice must be in 0..19")
	}
	if c.Disk.Enabled && c.Disk.IndexPath == "" {
		return errors.New("disk.index_path is required")
	}
	return nil
}

func persistUUID(path string) (string, error) {
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	var document yaml.Node
	if err := yaml.Unmarshal(data, &document); err != nil {
		return "", err
	}
	if len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return "", errors.New("agent config must be a YAML mapping")
	}
	root := document.Content[0]
	var value *yaml.Node
	for i := 0; i < len(root.Content); i += 2 {
		if root.Content[i].Value == "uuid" {
			value = root.Content[i+1]
			if value.Value != "" {
				id, err := uuid.Parse(value.Value)
				if err != nil || id == uuid.Nil {
					return "", errors.New("invalid persisted UUID")
				}
				return id.String(), nil
			}
		}
	}
	id, err := uuid.NewRandom()
	if err != nil {
		return "", err
	}
	if value == nil {
		value = &yaml.Node{Kind: yaml.ScalarNode}
		root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "uuid"}, value)
	}
	value.Kind, value.Tag, value.Value = yaml.ScalarNode, "!!str", id.String()
	tmp, err := os.CreateTemp(filepath.Dir(path), ".agent-config-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	encoder := yaml.NewEncoder(tmp)
	encoder.SetIndent(2)
	err = errors.Join(encoder.Encode(&document), encoder.Close())
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	return id.String(), os.Rename(tmp.Name(), path)
}

// AddressPrefixes validates address rules and normalizes mapped IPv4 matches.
func AddressPrefixes(values []string) ([]netip.Prefix, error) {
	var prefixes []netip.Prefix
	for _, value := range values {
		var prefix netip.Prefix
		if ip, err := netip.ParseAddr(value); err == nil && ip.Zone() == "" {
			ip = ip.Unmap()
			prefix = netip.PrefixFrom(ip, ip.BitLen())
		} else {
			var err error
			prefix, err = netip.ParsePrefix(value)
			if err != nil {
				return nil, fmt.Errorf("invalid IP or CIDR %q", value)
			}
			if prefix.Addr().Is4In6() && prefix.Bits() >= 96 {
				prefix = netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()-96)
			}
		}
		prefixes = append(prefixes, prefix.Masked())
	}
	return prefixes, nil
}
