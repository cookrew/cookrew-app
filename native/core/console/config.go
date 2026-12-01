// Package console is console.cookrew.dev's own logic, ported from
// src/renderer/src/console (and the relay and pass code it wires): the
// session the page holds with the registry and renews with its device key,
// the device pass ("prove it's you"), each machine's door, the account's
// machines read through the relay (sealed end to end when the page holds the
// machine's connect code, core/seal2), and the navigator that decides which
// screen the page shows. Everything outside the rules (HTTP, storage, the
// key, the clock, navigation) is injected, as in the TS, so the whole of it
// runs in tests against a local registry, relay and Mac.
package console

import (
	"net/url"

	"golang.org/x/net/idna"
	"regexp"
	"strings"
	"sync"
)

// KV is a browser's storage: localStorage (kept) or sessionStorage (pending).
type KV interface {
	Get(key string) (string, bool)
	// Set fails where the browser keeps nothing (private browsing).
	Set(key, value string) error
	Remove(key string)
	Keys() []string
}

// MemKV is storage in memory (tests, and a page whose storage refuses).
type MemKV struct {
	mu sync.Mutex
	m  map[string]string
}

func (s *MemKV) Get(k string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.m[k]
	return v, ok
}

func (s *MemKV) Set(k, v string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[string]string{}
	}
	s.m[k] = v
	return nil
}

func (s *MemKV) Remove(k string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, k)
}

func (s *MemKV) Keys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, 0, len(s.m))
	for k := range s.m {
		out = append(out, k)
	}
	return out
}

// Config is what the page was built for (console-config.ts): the registry's
// API and auth hosts, and the standalone relay nodes it may reach.
type Config struct {
	APIOrigin    string
	AuthOrigin   string
	RelayOrigins []string
}

var hostProfile = idna.New(idna.MapForLookup(), idna.Transitional(false), idna.CheckHyphens(false), idna.CheckJoiners(true), idna.BidiRule(), idna.StrictDomainName(false), idna.VerifyDNSLength(false))

var loopback = regexp.MustCompile(`^(localhost|[a-z0-9-]+\.localhost|127\.0\.0\.1)$`)

// OriginOf is a bare origin, https except on a loopback name; "" for anything else (console-config.ts · originOf).
func OriginOf(raw string) string {
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Opaque != "" {
		return ""
	}
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	if path != "/" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(raw, "#") || u.User != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	if !strings.Contains(host, ":") {
		// A domain as new URL writes it: UTS #46, non-transitional (url_whatwg.go · hostProfile).
		ascii, err := hostProfile.ToASCII(host)
		if err != nil || ascii == "" {
			return ""
		}
		host = ascii
	}
	port := u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	origin := scheme + "://" + host
	if strings.Contains(host, ":") {
		origin = scheme + "://[" + host + "]"
	}
	if port != "" {
		origin += ":" + port
	}
	if scheme == "https" {
		return origin
	}
	if scheme == "http" && loopback.MatchString(host) {
		return origin
	}
	return ""
}

// ReadConfig reads the page's <meta> tags; nil on a page that is not the console.
func ReadConfig(meta func(name string) string) *Config {
	if meta("cookrew-mode") != "console" {
		return nil
	}
	api, auth := OriginOf(meta("cookrew-api")), OriginOf(meta("cookrew-auth"))
	if api == "" || auth == "" {
		return nil
	}
	c := &Config{APIOrigin: api, AuthOrigin: auth}
	seen := map[string]bool{}
	for _, one := range strings.Split(meta("cookrew-relays"), ",") {
		one = strings.TrimSpace(one)
		if ReadNodeOrigin(one) != "" && !seen[one] {
			seen[one] = true
			c.RelayOrigins = append(c.RelayOrigins, one)
		}
	}
	return c
}

// AccountPage is where the account is managed, from the console.
func (c *Config) AccountPage() string { return c.AuthOrigin + "/account" }

// ReadNodeOrigin is path/relay-node-origin.ts · readNodeOrigin: the value when it is exactly an origin, else "".
func ReadNodeOrigin(value string) string {
	if value == "" || len(value) > 256 {
		return ""
	}
	if u, err := url.Parse(value); err != nil || strings.HasSuffix(u.Hostname(), ".") {
		return ""
	}
	if OriginOf(value) != value {
		return ""
	}
	return value
}
