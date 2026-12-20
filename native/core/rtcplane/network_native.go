//go:build !js

package rtcplane

import (
	"net"
	"sort"
	"strings"

	"github.com/wlynxg/anet"
)

// LocalNetwork names the private IPv4 addresses this device has now, sorted:
// when it changes the device is on another network, and a link that could not
// open before may open now (and one that is open may be gone).
func LocalNetwork() string {
	addrs, err := anet.InterfaceAddrs()
	if err != nil {
		return ""
	}
	var held []string
	for _, addr := range addrs {
		ipnet, ok := addr.(*net.IPNet)
		if !ok {
			continue
		}
		ip := ipnet.IP.To4()
		if ip == nil || ip.IsLoopback() || !(ip.IsPrivate() || ip.IsLinkLocalUnicast() || isTailnet(ip.String())) {
			continue
		}
		held = append(held, ip.String())
	}
	sort.Strings(held)
	return strings.Join(held, " ")
}
