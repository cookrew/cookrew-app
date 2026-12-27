// Package webcookies sets and reads the cookies of the app's web views
// (owner 12-08: 「set cookies和相应的适配先解决」). MyGo 0.10 implements cookies
// on desktops only: on a phone its Cookies module answers "not supported
// yet". This package is a MyGo plugin (mygo-plugin.json) with its own Kotlin
// (Android's CookieManager, androidx.webkit's getCookieInfo for the
// attributes) and Swift (WKWebsiteDataStore.default().httpCookieStore); on a
// desktop it uses MyGo's Cookies.
//
// Every card page uses the web views' default store, on every platform.
package webcookies

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const pluginID = "webcookies"

// Cookie is one cookie in the Mac's vault shape (src/main/card-cookie-shape.ts ·
// VaultCookie): a leading dot on the domain is a domain cookie, none a
// host-only one; Expires in seconds since 1970, zero for a session cookie.
type Cookie struct {
	Name     string  `json:"name"`
	Value    string  `json:"value"`
	Domain   string  `json:"domain"`
	Path     string  `json:"path"`
	Expires  float64 `json:"expires,omitempty"`
	HTTPOnly bool    `json:"httpOnly"`
	Secure   bool    `json:"secure"`
	SameSite string  `json:"sameSite,omitempty"`
}

// Set puts cookies into the web views' store for the page at pageURL; how many went in.
func Set(ctx context.Context, pageURL string, cookies []Cookie) (int, error) {
	if len(cookies) == 0 {
		return 0, nil
	}
	host, err := hostOf(pageURL)
	if err != nil {
		return 0, err
	}
	switch runtime.GOOS {
	case "android":
		lines := make([]string, 0, len(cookies))
		for _, c := range cookies {
			lines = append(lines, SetCookieLine(c, host))
		}
		var out struct{ Set int }
		err := mygo.Native(pluginID).Call(ctx, "set", map[string]any{"url": pageURL, "lines": lines}, &out)
		return out.Set, err
	case "ios":
		var out struct{ Set int }
		err := mygo.Native(pluginID).Call(ctx, "set", map[string]any{"url": pageURL, "cookies": cookies}, &out)
		return out.Set, err
	}
	set := 0
	for _, c := range cookies {
		if err := mygo.Cookies.Set(toMyGo(c)); err == nil {
			set++
		}
	}
	return set, nil
}

// List reads the cookies the web views send to pageURL, HttpOnly ones included.
func List(ctx context.Context, pageURL string) ([]Cookie, error) {
	host, err := hostOf(pageURL)
	if err != nil {
		return nil, err
	}
	switch runtime.GOOS {
	case "android":
		var out struct {
			Lines []string `json:"lines"`
			Full  bool     `json:"full"`
		}
		if err := mygo.Native(pluginID).Call(ctx, "list", map[string]any{"url": pageURL}, &out); err != nil {
			return nil, err
		}
		return ParseLines(out.Lines, host, out.Full), nil
	case "ios":
		var out struct {
			Cookies []Cookie `json:"cookies"`
		}
		err := mygo.Native(pluginID).Call(ctx, "list", map[string]any{"url": pageURL}, &out)
		return out.Cookies, err
	}
	list, err := mygo.Cookies.List(mygo.CookieFilter{URL: pageURL})
	if err != nil {
		return nil, err
	}
	cookies := make([]Cookie, 0, len(list))
	for _, c := range list {
		cookies = append(cookies, fromMyGo(c))
	}
	return cookies, nil
}

// ErrNoClear is a build whose web views cannot be cleared from here.
var ErrNoClear = errors.New("webcookies: the web views cannot be cleared here")

// Clear takes every site's cookies and page storage out of the web views' one store. It answers
// once they are gone.
func Clear(ctx context.Context) error {
	if runtime.GOOS != "android" {
		return ErrNoClear
	}
	var out struct{ Cleared bool }
	if err := mygo.Native(pluginID).Call(ctx, "clear", map[string]any{}, &out); err != nil {
		return err
	}
	if !out.Cleared {
		return ErrNoClear
	}
	return nil
}

// SetCookieLine is c as a Set-Cookie header value for a page of host: a
// host-only cookie (no leading dot) carries no Domain, as Chrome keeps it,
// and a __Host- cookie must not.
func SetCookieLine(c Cookie, host string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s=%s", c.Name, c.Value)
	path := c.Path
	if path == "" {
		path = "/"
	}
	fmt.Fprintf(&b, "; Path=%s", path)
	if strings.HasPrefix(c.Domain, ".") && !strings.HasPrefix(c.Name, "__Host-") {
		fmt.Fprintf(&b, "; Domain=%s", c.Domain)
	}
	if c.Expires > 0 {
		fmt.Fprintf(&b, "; Expires=%s", time.Unix(int64(c.Expires), 0).UTC().Format(http.TimeFormat))
	}
	if c.Secure || strings.EqualFold(c.SameSite, "none") || strings.HasPrefix(c.Name, "__Secure-") || strings.HasPrefix(c.Name, "__Host-") {
		b.WriteString("; Secure")
	}
	if c.HTTPOnly {
		b.WriteString("; HttpOnly")
	}
	if c.SameSite != "" {
		fmt.Fprintf(&b, "; SameSite=%s", sameSiteWord(c.SameSite))
	}
	return b.String()
}

// ParseLines reads Android's answer: Set-Cookie lines with their attributes
// (full), or bare name=value pairs from an older WebView, which are then
// taken as host-only session cookies of host.
func ParseLines(lines []string, host string, full bool) []Cookie {
	cookies := make([]Cookie, 0, len(lines))
	for _, line := range lines {
		if !full {
			name, value, ok := strings.Cut(strings.TrimSpace(line), "=")
			if ok && name != "" {
				cookies = append(cookies, Cookie{Name: name, Value: value, Domain: host, Path: "/"})
			}
			continue
		}
		hc, err := http.ParseSetCookie(line)
		if err != nil || hc.Name == "" {
			continue
		}
		c := Cookie{Name: hc.Name, Value: hc.Value, Domain: host, Path: hc.Path, Secure: hc.Secure, HTTPOnly: hc.HttpOnly}
		// Android writes every cookie's domain, a host-only one's without a dot
		// (domain=github.com) and a domain cookie's with it (domain=.github.com);
		// http.ParseSetCookie drops that dot, which made every host-only cookie a
		// domain one. Back on the Mac and then on the phone again, the copy stood
		// beside the site's own (two _gh_sess): GitHub read the stale one and its
		// 2FA said "Sign-in request failed" (STATUS_NOT_FOUND).
		if d := rawDomain(line); d != "" && !strings.HasPrefix(hc.Name, "__Host-") {
			if strings.HasPrefix(d, ".") {
				c.Domain = "." + strings.TrimPrefix(strings.ToLower(d), ".")
			} else {
				c.Domain = strings.ToLower(d)
			}
		}
		if c.Path == "" {
			c.Path = "/"
		}
		if !hc.Expires.IsZero() {
			c.Expires = float64(hc.Expires.Unix())
		}
		switch hc.SameSite {
		case http.SameSiteStrictMode:
			c.SameSite = "Strict"
		case http.SameSiteLaxMode:
			c.SameSite = "Lax"
		case http.SameSiteNoneMode:
			c.SameSite = "None"
		}
		cookies = append(cookies, c)
	}
	return cookies
}

func sameSiteWord(s string) string {
	switch strings.ToLower(s) {
	case "strict":
		return "Strict"
	case "none":
		return "None"
	}
	return "Lax"
}

func hostOf(pageURL string) (string, error) {
	u, err := url.Parse(pageURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" {
		return "", fmt.Errorf("webcookies: %q is no web page", pageURL)
	}
	return strings.ToLower(u.Hostname()), nil
}

func toMyGo(c Cookie) mygo.Cookie {
	m := mygo.Cookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly}
	if c.Expires > 0 {
		m.Expires = time.Unix(int64(c.Expires), 0)
	}
	switch strings.ToLower(c.SameSite) {
	case "strict":
		m.SameSite = mygo.CookieSameSiteStrict
	case "none":
		m.SameSite = mygo.CookieSameSiteNone
	case "lax":
		m.SameSite = mygo.CookieSameSiteLax
	}
	return m
}

func fromMyGo(m mygo.Cookie) Cookie {
	c := Cookie{Name: m.Name, Value: m.Value, Domain: m.Domain, Path: m.Path, Secure: m.Secure, HTTPOnly: m.HTTPOnly}
	if c.Path == "" {
		c.Path = "/"
	}
	if !m.Expires.IsZero() {
		c.Expires = float64(m.Expires.Unix())
	}
	switch m.SameSite {
	case mygo.CookieSameSiteStrict:
		c.SameSite = "Strict"
	case mygo.CookieSameSiteNone:
		c.SameSite = "None"
	case mygo.CookieSameSiteLax:
		c.SameSite = "Lax"
	}
	return c
}

// rawDomain is the Domain attribute of a Set-Cookie line as written, its
// leading dot kept; "" when it has none.
func rawDomain(line string) string {
	for _, part := range strings.Split(line, ";")[1:] {
		k, v, _ := strings.Cut(strings.TrimSpace(part), "=")
		if strings.EqualFold(strings.TrimSpace(k), "domain") {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
