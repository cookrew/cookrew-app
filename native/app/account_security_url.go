package app

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// What auth-gate.ts asks of a pasted line beyond `new URL` (url_whatwg.go):
// URLSearchParams on its query and fragment, and /[\s/]/ on a bare token.

var jsSpaceOrSlash = regexp.MustCompile(`[/` + jsSpace + `]`)

func hasJSSpaceOrSlash(s string) bool { return jsSpaceOrSlash.MatchString(s) }

// pairingURL is `new URL(s)` for a pasted pairing line. parseWebURL refuses
// credentials and non-special authorities because the browser card never
// meets them; a pasted line can, and only its query and fragment matter here,
// so the userinfo is dropped (after the checks the standard makes of it) and
// a non-special authority is checked as an opaque host.
func pairingURL(input string) (webURL, bool) {
	input = strings.TrimFunc(input, isC0Space)
	input = strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, input)
	colon := strings.IndexByte(input, ':')
	if colon < 1 {
		return parseWebURL(input)
	}
	scheme, rest := strings.ToLower(input[:colon]), input[colon+1:]
	if _, special := specialPorts[scheme]; special && scheme != "file" {
		lead := len(rest) - len(strings.TrimLeft(rest, `/\`))
		end := strings.IndexAny(rest[lead:], `/\?#`)
		if end < 0 {
			end = len(rest) - lead
		}
		authority := rest[lead : lead+end]
		if at := strings.LastIndexByte(authority, '@'); at >= 0 {
			if at == len(authority)-1 {
				return webURL{}, false
			}
			rest = rest[:lead] + authority[at+1:] + rest[lead+end:]
		}
		return parseWebURL(input[:colon+1] + rest)
	}
	if !strings.HasPrefix(rest, "//") || !isAlpha(input[0]) {
		return parseWebURL(input)
	}
	if _, ok := parseWebURL(input[:colon+1]); !ok {
		return webURL{}, false // the scheme itself
	}
	rest = rest[2:]
	end := strings.IndexAny(rest, "/?#")
	if end < 0 {
		end = len(rest)
	}
	hostPort := rest[:end]
	if at := strings.LastIndexByte(hostPort, '@'); at >= 0 {
		if at == len(hostPort)-1 {
			return webURL{}, false
		}
		hostPort = hostPort[at+1:]
	}
	host, port := hostPort, ""
	if !strings.HasPrefix(hostPort, "[") {
		if i := strings.IndexByte(hostPort, ':'); i >= 0 {
			host, port = hostPort[:i], hostPort[i+1:]
		}
	} else if i := strings.LastIndex(hostPort, "]:"); i >= 0 {
		host, port = hostPort[:i+1], hostPort[i+2:]
	}
	if strings.Trim(port, "0123456789") != "" {
		return webURL{}, false
	}
	if digits := strings.TrimLeft(port, "0"); len(digits) > 5 || len(digits) == 5 && digits > "65535" {
		return webURL{}, false
	}
	if strings.HasPrefix(host, "[") {
		if _, ok := parseHost(host); !ok {
			return webURL{}, false
		}
	} else if strings.ContainsAny(host, "\x00\t\n\r #/:<>?@[\\]^|") {
		return webURL{}, false
	}
	u := webURL{scheme: scheme}
	tail := rest[end:]
	if i := strings.IndexByte(tail, '#'); i >= 0 {
		u.fragment = "#" + percentEncode(tail[i+1:], inFragment)
		tail = tail[:i]
	}
	if i := strings.IndexByte(tail, '?'); i >= 0 {
		u.query = "?" + percentEncode(tail[i+1:], inQuery)
	}
	return u, true
}

// urlHash is URL.hash: "" for no fragment and for an empty one.
func urlHash(u webURL) string {
	if u.fragment == "#" {
		return ""
	}
	return u.fragment
}

// searchParam is URLSearchParams(query).get(name): the first pair named so.
func searchParam(query, name string) (string, bool) {
	query = strings.TrimPrefix(query, "?")
	for _, pair := range strings.Split(query, "&") {
		if pair == "" {
			continue
		}
		k, v, _ := strings.Cut(pair, "=")
		if formDecode(k) == name {
			return formDecode(v), true
		}
	}
	return "", false
}

func formDecode(s string) string { return utf8Decode(percentDecode(strings.ReplaceAll(s, "+", " "))) }

// utf8Decode is the Encoding Standard's UTF-8 decode: one U+FFFD per maximal invalid subpart.
func utf8Decode(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	var sb strings.Builder
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		if r != utf8.RuneError || size > 1 {
			sb.WriteRune(r)
			i += size
			continue
		}
		sb.WriteRune(utf8.RuneError)
		i += maximalSubpart(s[i:])
	}
	return sb.String()
}

// maximalSubpart is how many bytes one U+FFFD stands for at the start of b.
func maximalSubpart(b string) int {
	c := b[0]
	var need int
	lo, hi := byte(0x80), byte(0xBF)
	switch {
	case c >= 0xC2 && c <= 0xDF:
		need = 1
	case c >= 0xE0 && c <= 0xEF:
		need = 2
		if c == 0xE0 {
			lo = 0xA0
		} else if c == 0xED {
			hi = 0x9F
		}
	case c >= 0xF0 && c <= 0xF4:
		need = 3
		if c == 0xF0 {
			lo = 0x90
		} else if c == 0xF4 {
			hi = 0x8F
		}
	default:
		return 1
	}
	n := 1
	for k := 0; k < need && n < len(b); k++ {
		if b[n] < lo || b[n] > hi {
			break
		}
		lo, hi = 0x80, 0xBF
		n++
	}
	return n
}
