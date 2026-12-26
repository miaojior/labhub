package config

import (
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAddressPrefixesMatchExactMappedIPAndCIDR(t *testing.T) {
	prefixes, err := AddressPrefixes([]string{"10.23.0.1", "::ffff:127.0.0.0/104", "::1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(prefixes) != 3 || !prefixes[0].Contains(netip.MustParseAddr("10.23.0.1")) ||
		prefixes[0].Contains(netip.MustParseAddr("10.23.0.2")) ||
		!prefixes[1].Contains(netip.MustParseAddr("127.3.2.1")) ||
		!prefixes[2].Contains(netip.MustParseAddr("::1")) {
		t.Fatalf("unexpected prefixes: %v", prefixes)
	}
	if _, err := AddressPrefixes([]string{"10.8"}); err == nil {
		t.Fatal("accepted ambiguous incomplete address")
	}
}

func TestConfigPersistsUUIDAndLoadsDeploymentExclusions(t *testing.T) {
	t.Setenv("ICPS_CLIENT_SECRET", "fixture-key")
	file := filepath.Join(t.TempDir(), "agent.yaml")
	yaml := `display_name: demo
panel_address: 192.0.2.43:8443
network:
  window: 10s
  exclude_remote_addresses: ["127.0.0.0/8", "::1", "192.0.2.18"]
  exclude_local_addresses: []
`
	if err := os.WriteFile(file, []byte(yaml), 0600); err != nil {
		t.Fatal(err)
	}
	first, err := Load(file)
	if err != nil {
		t.Fatal(err)
	}
	again, err := Load(file)
	if err != nil {
		t.Fatal(err)
	}
	if again.Network.Window.Value() != time.Minute || again.Network.PollInterval.Value() != time.Second || again.ReportInterval.Value() != time.Minute {
		t.Fatal("legacy network window must upgrade independently of polling and reporting")
	}
	if first.UUID == "" || again.UUID != first.UUID || again.LocalStorage.RetentionDays != 90 ||
		len(again.Network.ExcludeRemoteAddresses) != 3 || len(again.Network.ExcludeLocalAddresses) != 0 {
		t.Fatalf("unexpected reloaded config: UUID=%q retention=%d filters=%v", again.UUID, again.LocalStorage.RetentionDays, again.Network)
	}
}
