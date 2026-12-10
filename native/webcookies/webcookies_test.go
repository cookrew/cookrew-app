package webcookies

import (
	"strings"
	"testing"
)

// The Mac's vault cookies go to Android as Set-Cookie lines and come back from
// getCookieInfo's lines: a round trip keeps name, value, domain or host-only,
// path, expiry, Secure, HttpOnly and SameSite.
func TestSetCookieLineAndBack(t *testing.T) {
	in := []Cookie{
		{Name: "SID", Value: "abc", Domain: ".google.com", Path: "/", Expires: 1900000000, Secure: true, HTTPOnly: true, SameSite: "None"},
		{Name: "user_session", Value: "s", Domain: "github.com", Path: "/", HTTPOnly: true, Secure: true, SameSite: "Lax"},
		{Name: "__Host-x", Value: "h", Domain: ".example.com", Path: "/"},
	}
	lines := make([]string, len(in))
	for i, c := range in {
		lines[i] = SetCookieLine(c, "drive.google.com")
	}
	if want := "SID=abc; Path=/; Domain=.google.com; Expires=Sun, 17 Mar 2030 17:46:40 GMT; Secure; HttpOnly; SameSite=None"; lines[0] != want {
		t.Fatalf("domain cookie line\n got %s\nwant %s", lines[0], want)
	}
	if strings.Contains(lines[1], "Domain=") {
		t.Fatalf("a host-only cookie names no Domain: %s", lines[1])
	}
	if strings.Contains(lines[2], "Domain=") || !strings.Contains(lines[2], "Secure") {
		t.Fatalf("a __Host- cookie is Secure with no Domain: %s", lines[2])
	}
	back := ParseLines(lines[:2], "github.com", true)
	if back[0].Domain != ".google.com" || back[0].Expires != 1900000000 || !back[0].HTTPOnly || !back[0].Secure || back[0].SameSite != "None" {
		t.Fatalf("domain cookie back: %+v", back[0])
	}
	if back[1].Domain != "github.com" || back[1].Expires != 0 || back[1].SameSite != "Lax" {
		t.Fatalf("host-only session cookie back: %+v", back[1])
	}
}

// An older WebView answers bare pairs: host-only session cookies of the page's host.
func TestParseBarePairs(t *testing.T) {
	got := ParseLines([]string{"a=1", " b=two=2", "junk"}, "github.com", false)
	if len(got) != 2 || got[1].Name != "b" || got[1].Value != "two=2" || got[0].Domain != "github.com" || got[0].Path != "/" {
		t.Fatalf("bare pairs: %+v", got)
	}
}

func TestHostOf(t *testing.T) {
	if _, err := hostOf("screen://main"); err == nil {
		t.Fatal("a screen is no web page")
	}
	if h, _ := hostOf("https://Drive.Google.com/x"); h != "drive.google.com" {
		t.Fatalf("host %q", h)
	}
}

// Android's getCookieInfo writes every cookie's domain: a host-only one with no
// dot, a domain cookie with it. Reading that back must keep host-only cookies
// host-only (S24, 12-10: GitHub's _gh_sess and __Host-ghlw came back as
// .github.com, a second copy stood beside the site's own, and its 2FA failed).
func TestAndroidLinesKeepHostOnlyCookiesHostOnly(t *testing.T) {
	back := ParseLines([]string{
		"_gh_sess=a; domain=github.com; path=/; secure; httponly; samesite=lax",
		"__Host-ghlw=b; domain=github.com; path=/; secure; httponly",
		"__Host-odd=c; domain=.github.com; path=/; secure",
		"logged_in=no; domain=.github.com; path=/; expires=Sun, 17 Mar 2030 17:46:40 GMT; secure; httponly",
		"bare=d; path=/",
	}, "github.com", true)
	want := []string{"github.com", "github.com", "github.com", ".github.com", "github.com"}
	for i, c := range back {
		if c.Domain != want[i] {
			t.Errorf("%s came back with domain %q, want %q", c.Name, c.Domain, want[i])
		}
	}
}
