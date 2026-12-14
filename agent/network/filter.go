package network

import "net/netip"

func (c Config) excludes(local, remote netip.Addr) bool {
	return matchesPrefix(c.ExcludeLocalAddresses, local) || matchesPrefix(c.ExcludeRemoteAddresses, remote)
}

func matchesPrefix(prefixes []netip.Prefix, addr netip.Addr) bool {
	addr = addr.Unmap()
	for _, prefix := range prefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}
