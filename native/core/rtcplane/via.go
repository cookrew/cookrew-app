package rtcplane

import (
	"regexp"
	"strconv"
	"strings"
)

// Network is what a link runs on, by the Mac's word for it (path/rtc-adopt.ts · LinkNetwork).
type Network string

const (
	LAN     Network = "lan"
	Tailnet Network = "tailnet"
	// STUN is a pair of public addresses the two ends learned by STUN: no relay in the middle.
	STUN Network = "stun"
	// TURN is the Mac's relay candidate at its node's TURN server.
	TURN Network = "turn"
	// Other is a name for no path the console knows. The old console never
	// carried anything on such a link: it closed it and stayed on the relay.
	Other Network = "other"
)

// ViaSTUN is the Mac's name for a link between public addresses (rtc-peer.ts · RTC_DIRECT_STUN).
const ViaSTUN = "direct:stun"

var turnVia = regexp.MustCompile(`^turn:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// Classify is classifyLinkVia: the Mac names a link by the address it answered
// on (its LAN or tailnet address), `turn:<node>` on its relay candidate, and
// `direct:stun` on a public pair. Any other name, "unknown" included, is Other.
func Classify(via string) Network {
	switch {
	case via == ViaSTUN:
		return STUN
	case turnVia.MatchString(via):
		return TURN
	case isTailnet(via):
		return Tailnet
	case isLAN(via):
		return LAN
	}
	return Other
}

func bareHost(host string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(host, "["), "]"))
}

// ipv4 is shared/path-badge.ts · ipv4Parts: four decimal parts of at most three digits, each 0 to 255.
func ipv4(host string) ([4]int, bool) {
	var out [4]int
	parts := strings.Split(host, ".")
	if len(parts) != 4 {
		return out, false
	}
	for i, part := range parts {
		if len(part) == 0 || len(part) > 3 || strings.Trim(part, "0123456789") != "" {
			return out, false
		}
		n, _ := strconv.Atoi(part)
		if n > 255 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// isTailnet is isTailnetHostname: 100.64/10 (the range Tailscale hands out), its names and its ULA block.
func isTailnet(host string) bool {
	h := bareHost(host)
	if strings.HasSuffix(h, ".ts.net") || strings.HasPrefix(h, "fd7a:115c:a1e0") {
		return true
	}
	v4, ok := ipv4(h)
	return ok && v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127
}

// isLAN is isLanHostname: the private, loopback and link-local ranges, minus the tailnet's.
func isLAN(host string) bool {
	h := bareHost(host)
	if isTailnet(h) {
		return false
	}
	if h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if v4, ok := ipv4(h); ok {
		return v4[0] == 10 || v4[0] == 127 || (v4[0] == 192 && v4[1] == 168) ||
			(v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] == 169 && v4[1] == 254)
	}
	if strings.Contains(h, ":") {
		// Unique-local (fc00::/7) and link-local (fe80::/10), and loopback.
		return strings.HasPrefix(h, "fc") || strings.HasPrefix(h, "fd") || h == "::1" ||
			strings.HasPrefix(h, "fe8") || strings.HasPrefix(h, "fe9") || strings.HasPrefix(h, "fea") || strings.HasPrefix(h, "feb")
	}
	return false
}
