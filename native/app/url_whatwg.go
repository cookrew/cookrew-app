package app

import (
	"fmt"
	"net/netip"
	"strconv"
	"strings"

	"golang.org/x/net/idna"
)

// webURL is what `new URL(s)` makes of an absolute address, as far as the
// browser card reads it (address-bar.ts, BrowserLayer.tsx · shortUrl): its
// href, host and pathname. The WHATWG URL Standard's basic parser for the
// special schemes and for opaque ones, without a base; ok is false where
// `new URL` throws. Checked against Node's URL (browser_tabs_oracle_test.go).
type webURL struct {
	scheme   string
	hostname string
	port     string
	hasHost  bool
	path     string // pathname as serialized
	query    string // with its "?" when present
	fragment string // with its "#" when present
}

var specialPorts = map[string]string{"http": "80", "https": "443", "ftp": "21", "ws": "80", "wss": "443", "file": ""}

func (u webURL) host() string {
	if u.port != "" {
		return u.hostname + ":" + u.port
	}
	return u.hostname
}

func (u webURL) href() string {
	s := u.scheme + ":"
	if u.hasHost {
		s += "//" + u.host()
	}
	return s + u.path + u.query + u.fragment
}

func isC0Space(r rune) bool { return r <= 0x20 }

// percent-encode sets (URL Standard §1.3).
func inC0(b byte) bool { return b < 0x20 || b > 0x7e }
func inFragment(b byte) bool {
	return inC0(b) || b == ' ' || b == '"' || b == '<' || b == '>' || b == '`'
}
func inQuery(b byte) bool {
	return inC0(b) || b == ' ' || b == '"' || b == '#' || b == '<' || b == '>'
}
func inSpecialQuery(b byte) bool { return inQuery(b) || b == '\'' }
func inPath(b byte) bool {
	return inQuery(b) || b == '?' || b == '^' || b == '`' || b == '{' || b == '}'
}

func percentEncode(s string, set func(byte) bool) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if set(c) {
			fmt.Fprintf(&b, "%%%02X", c)
		} else {
			b.WriteByte(c)
		}
	}
	return b.String()
}

func percentDecode(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) && isHex(s[i+1]) && isHex(s[i+2]) {
			v, _ := strconv.ParseUint(s[i+1:i+3], 16, 8)
			b.WriteByte(byte(v))
			i += 2
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func isAlpha(c byte) bool { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' }

// parseWebURL is `new URL(input)`.
func parseWebURL(input string) (webURL, bool) {
	input = strings.TrimFunc(input, isC0Space)
	input = strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, input)
	colon := strings.IndexByte(input, ':')
	if colon < 1 || !isAlpha(input[0]) {
		return webURL{}, false
	}
	for i := 1; i < colon; i++ {
		c := input[i]
		if !isAlpha(c) && !(c >= '0' && c <= '9') && c != '+' && c != '-' && c != '.' {
			return webURL{}, false
		}
	}
	u := webURL{scheme: strings.ToLower(input[:colon])}
	rest := input[colon+1:]
	defPort, special := specialPorts[u.scheme]
	if !special {
		return parseOpaque(u, rest)
	}
	slash := func(c byte) bool { return c == '/' || c == '\\' }
	if u.scheme == "file" {
		u.hasHost = true
		if len(rest) >= 2 && slash(rest[0]) && slash(rest[1]) {
			rest = rest[2:]
			end := strings.IndexAny(rest, "/\\?#")
			if end < 0 {
				end = len(rest)
			}
			if h := rest[:end]; h != "" {
				host, ok := parseHost(h)
				if !ok {
					return webURL{}, false
				}
				if host != "localhost" {
					u.hostname = host
				}
			}
			rest = rest[end:]
		}
		return withPathQueryFragment(u, rest)
	}
	for len(rest) > 0 && slash(rest[0]) {
		rest = rest[1:]
	}
	end := strings.IndexAny(rest, "/\\?#")
	if end < 0 {
		end = len(rest)
	}
	authority := rest[:end]
	rest = rest[end:]
	if at := strings.LastIndexByte(authority, '@'); at >= 0 {
		return webURL{}, false // credentials: not an address anyone types into the card
	}
	hostPart, port := authority, ""
	if i := strings.LastIndexByte(authority, ':'); i >= 0 && !strings.Contains(authority[i:], "]") {
		hostPart, port = authority[:i], authority[i+1:]
		for j := 0; j < len(port); j++ {
			if port[j] < '0' || port[j] > '9' {
				return webURL{}, false
			}
		}
		if port != "" {
			n, err := strconv.Atoi(port)
			if err != nil || n > 65535 {
				return webURL{}, false
			}
			port = strconv.Itoa(n)
			if port == defPort {
				port = ""
			}
		}
	}
	if hostPart == "" {
		return webURL{}, false
	}
	host, ok := parseHost(hostPart)
	if !ok {
		return webURL{}, false
	}
	u.hostname, u.port, u.hasHost = host, port, true
	return withPathQueryFragment(u, rest)
}

func withPathQueryFragment(u webURL, rest string) (webURL, bool) {
	if i := strings.IndexByte(rest, '#'); i >= 0 {
		u.fragment = "#" + percentEncode(rest[i+1:], inFragment)
		rest = rest[:i]
	}
	if i := strings.IndexByte(rest, '?'); i >= 0 {
		u.query = "?" + percentEncode(rest[i+1:], inSpecialQuery)
		rest = rest[:i]
	}
	rest = strings.ReplaceAll(rest, "\\", "/")
	segs := strings.Split(strings.TrimPrefix(rest, "/"), "/")
	var out []string
	for i, seg := range segs {
		last := i == len(segs)-1
		switch strings.ToLower(seg) {
		case "..", ".%2e", "%2e.", "%2e%2e":
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
			if last {
				out = append(out, "")
			}
		case ".", "%2e":
			if last {
				out = append(out, "")
			}
		default:
			out = append(out, percentEncode(seg, inPath))
		}
	}
	u.path = "/" + strings.Join(out, "/")
	return u, true
}

// parseOpaque is a URL with no host (about:blank, mailto:…).
func parseOpaque(u webURL, rest string) (webURL, bool) {
	if strings.HasPrefix(rest, "//") {
		return webURL{}, false // a non-special authority: not one the card reads
	}
	if i := strings.IndexByte(rest, '#'); i >= 0 {
		u.fragment = "#" + percentEncode(rest[i+1:], inFragment)
		rest = rest[:i]
	}
	if i := strings.IndexByte(rest, '?'); i >= 0 {
		u.query = "?" + percentEncode(rest[i+1:], inQuery)
		rest = rest[:i]
	}
	u.path = percentEncode(rest, inC0)
	return u, true
}

var hostProfile = idna.New(idna.MapForLookup(), idna.Transitional(false), idna.CheckHyphens(false), idna.CheckJoiners(true), idna.BidiRule(), idna.StrictDomainName(false), idna.VerifyDNSLength(false))

// parseHost is the host parser for a special URL: an IPv6 literal, a domain
// as its ASCII form, or an IPv4 address when its last label is a number.
func parseHost(input string) (string, bool) {
	if strings.HasPrefix(input, "[") {
		if !strings.HasSuffix(input, "]") {
			return "", false
		}
		a, err := netip.ParseAddr(input[1 : len(input)-1])
		if err != nil || !a.Is6() || a.Zone() != "" || a.Is4In6() {
			return "", false
		}
		return "[" + a.String() + "]", true
	}
	domain := percentDecode(input)
	ascii, err := hostProfile.ToASCII(domain)
	if err != nil || ascii == "" {
		return "", false
	}
	for i := 0; i < len(ascii); i++ {
		if strings.IndexByte("\x00\t\n\r #/:<>?@[\\]^|%\x7f", ascii[i]) >= 0 || ascii[i] < 0x20 {
			return "", false
		}
	}
	if endsInNumber(ascii) {
		return parseIPv4(ascii)
	}
	return ascii, true
}

func endsInNumber(s string) bool {
	parts := strings.Split(s, ".")
	if parts[len(parts)-1] == "" {
		if len(parts) == 1 {
			return false
		}
		parts = parts[:len(parts)-1]
	}
	last := parts[len(parts)-1]
	if last != "" && strings.Trim(last, "0123456789") == "" {
		return true
	}
	_, ok := ipv4Number(last)
	return ok && (strings.HasPrefix(last, "0x") || strings.HasPrefix(last, "0X"))
}

func ipv4Number(s string) (uint64, bool) {
	if s == "" {
		return 0, false
	}
	base := 10
	switch {
	case len(s) >= 2 && (s[:2] == "0x" || s[:2] == "0X"):
		s, base = s[2:], 16
	case len(s) >= 2 && s[0] == '0':
		s, base = s[1:], 8
	}
	if s == "" {
		return 0, true
	}
	n, err := strconv.ParseUint(s, base, 64)
	if err != nil {
		if ne, ok := err.(*strconv.NumError); ok && ne.Err == strconv.ErrRange {
			return 1 << 40, true // too large: an address no part may be
		}
		return 0, false
	}
	return n, true
}

func parseIPv4(s string) (string, bool) {
	parts := strings.Split(s, ".")
	if parts[len(parts)-1] == "" && len(parts) > 1 {
		parts = parts[:len(parts)-1]
	}
	if len(parts) > 4 {
		return "", false
	}
	nums := make([]uint64, len(parts))
	for i, p := range parts {
		n, ok := ipv4Number(p)
		if !ok {
			return "", false
		}
		nums[i] = n
	}
	for _, n := range nums[:len(nums)-1] {
		if n > 255 {
			return "", false
		}
	}
	last := nums[len(nums)-1]
	if last >= 1<<(8*(5-len(nums))) {
		return "", false
	}
	addr := last
	for i, n := range nums[:len(nums)-1] {
		addr += n << (8 * (3 - i))
	}
	return fmt.Sprintf("%d.%d.%d.%d", addr>>24, addr>>16&255, addr>>8&255, addr&255), true
}
