// Package network collects IPv4 and IPv6 socket I/O from the Linux host.
package network

import (
	"fmt"
	"net/netip"
	"time"
)

// Config controls kernel map size, aggregation timing and endpoint exclusions.
// The zero values for sizes and periods select their defaults.
type Config struct {
	MapCapacity         uint32
	PollInterval        time.Duration
	AggregationInterval time.Duration
	Location            *time.Location

	// Empty lists leave the corresponding endpoint unrestricted. Use IPv4
	// prefixes to match IPv4 and IPv4-mapped IPv6 addresses.
	ExcludeRemoteAddresses []netip.Prefix
	ExcludeLocalAddresses  []netip.Prefix
}

// Sample contains the increments for a connection and process ancestry within
// a window. Timestamp is the window start. Missing metadata is left empty.
type Sample struct {
	Timestamp time.Time `json:"timestamp"`
	SendBytes uint64    `json:"send_bytes"`
	RecvBytes uint64    `json:"recv_bytes"`
	SendOps   uint64    `json:"send_ops"`
	RecvOps   uint64    `json:"recv_ops"`
	UID       uint32    `json:"uid"`
	PID       uint32    `json:"pid"`
	PPID      uint32    `json:"ppid"`
	GPPID     uint32    `json:"gppid"`
	Name      string    `json:"name"`
	Exe       string    `json:"exe"`
	Cmdline   string    `json:"cmdline"`
	PName     string    `json:"pname"`
	PExe      string    `json:"pexe"`
	PCmdline  string    `json:"pcmdline"`
	GPName    string    `json:"gpname"`
	GPExe     string    `json:"gpexe"`
	GPCmdline string    `json:"gpcmdline"`
	Family    uint16    `json:"family"`
	Protocol  uint16    `json:"protocol"`
	LAddr     string    `json:"laddr"`
	RAddr     string    `json:"raddr"`
	LPort     uint16    `json:"lport"`
	RPort     uint16    `json:"rport"`
	NetNS     uint64    `json:"netns"`
	Domain    string    `json:"domain"`
}

// Events is the combined count of send and receive operations.
func (s Sample) Events() uint64 {
	return s.SendOps + s.RecvOps
}

func (c *Config) setDefaults() error {
	if c.MapCapacity == 0 {
		c.MapCapacity = 65536
	}
	if c.PollInterval == 0 {
		c.PollInterval = time.Second
	}
	if c.AggregationInterval == 0 {
		c.AggregationInterval = 10 * time.Second
	}
	if c.PollInterval < 0 || c.AggregationInterval < 0 {
		return fmt.Errorf("network poll and aggregation intervals must be positive")
	}
	if c.Location == nil {
		c.Location = time.FixedZone("Asia/Shanghai", 8*3600)
	}
	return nil
}

func endpointText(addr netip.Addr) string {
	if !addr.IsValid() {
		return ""
	}
	return addr.String()
}

func endpointAddr(family uint16, bytes [16]byte, known bool) netip.Addr {
	if !known {
		return netip.Addr{}
	}
	switch family {
	case 2:
		return netip.AddrFrom4([4]byte(bytes[:4]))
	case 10:
		return netip.AddrFrom16(bytes)
	default:
		return netip.Addr{}
	}
}
