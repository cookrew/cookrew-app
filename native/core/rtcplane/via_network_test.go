//go:build !js

package rtcplane

import (
	"strings"
	"testing"
)

// The network's name holds private addresses only, in one order.
func TestLocalNetworkNamesPrivateAddresses(t *testing.T) {
	name := LocalNetwork()
	if name != LocalNetwork() {
		t.Fatal("two looks at one network differ")
	}
	for _, ip := range strings.Fields(name) {
		if Classify(ip) != LAN && Classify(ip) != Tailnet {
			t.Errorf("%q is in the network's name", ip)
		}
		if strings.HasPrefix(ip, "127.") {
			t.Errorf("loopback %q is in the network's name", ip)
		}
	}
	t.Logf("this device: %d addresses", len(strings.Fields(name)))
}
