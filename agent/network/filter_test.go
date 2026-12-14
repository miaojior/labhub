package network

import (
	"net/netip"
	"testing"
)

func TestExcludeConnectionByConfiguredEndpoint(t *testing.T) {
	cfg := Config{
		ExcludeRemoteAddresses: []netip.Prefix{
			netip.MustParsePrefix("127.0.0.0/8"),
			netip.MustParsePrefix("::1/128"),
			netip.MustParsePrefix("10.23.0.4/32"),
		},
		ExcludeLocalAddresses: []netip.Prefix{
			netip.MustParsePrefix("192.0.2.0/28"),
			netip.MustParsePrefix("2001:db8::/64"),
		},
	}
	for _, tt := range []struct {
		name   string
		local  string
		remote string
		want   bool
	}{
		{"IPv4 loopback CIDR", "10.23.0.13", "127.12.34.56", true},
		{"IPv6 loopback", "2001:db9::1", "::1", true},
		{"mapped IPv4 loopback", "::ffff:10.23.0.13", "::ffff:127.0.0.42", true},
		{"exact remote address", "10.23.0.13", "10.23.0.4", true},
		{"mapped exact remote address", "::ffff:10.23.0.13", "::ffff:10.23.0.4", true},
		{"different remote on the same LAN", "10.23.0.13", "10.23.0.5", false},
		{"local IPv4 CIDR", "192.0.2.7", "10.23.0.5", true},
		{"local IPv6 CIDR", "2001:db8::1234", "2001:db9::1", true},
		{"matches both", "192.0.2.7", "10.23.0.4", true},
		{"lists apply only to their respective sides", "10.23.0.4", "192.0.2.7", false},
		{"known local match with unknown remote", "192.0.2.7", "", true},
		{"known remote match with invalid local", "invalid", "10.23.0.4", true},
		{"known local mismatch with unknown remote", "192.0.2.20", "", false},
		{"known remote mismatch with invalid local", "invalid", "10.23.0.5", false},
		{"both endpoints missing", "", "", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			local, _ := netip.ParseAddr(tt.local)
			remote, _ := netip.ParseAddr(tt.remote)
			if got := cfg.excludes(local, remote); got != tt.want {
				t.Fatalf("excludes(%v, %v) = %t, want %t", local, remote, got, tt.want)
			}
		})
	}
}

func TestEmptyExclusionsKeepLoopback(t *testing.T) {
	cfg := Config{}
	if cfg.excludes(netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("::1")) {
		t.Fatal("empty exclusion lists removed a loopback record")
	}
}
