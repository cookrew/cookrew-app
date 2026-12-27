package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// OPEN-IN-BROWSER.md · §1: what the button does, by where the card is.
func TestPlanExternalByWhereThePageIs(t *testing.T) {
	cases := []struct {
		raw      string
		remote   bool
		fileCard bool
		act      externalAct
	}{
		// The desktop (its own machine): every address the daemon's list allows opens as it is.
		{"https://example.com/a?b#c", false, false, extOpen},
		{"http://127.0.0.1:5173/", false, false, extOpen},
		{"http://localhost:3000/x", false, false, extOpen},
		{"file:///Users/me/report.html", false, false, extOpen},
		{"file:///Users/me/report.html", false, true, extOpen},
		// Another machine's card: the web as it is.
		{"https://example.com/a", true, false, extOpen},
		{"http://192.168.2.40:8080/", true, false, extOpen}, // reachable from the same LAN, harmless if not
		// Its loopback is not this device's.
		{"http://127.0.0.1:5173/", true, false, extOff},
		{"http://127.9.9.9:80/", true, false, extOff},
		{"http://localhost:3000/x", true, false, extOff},
		{"http://LOCALHOST.:3000/x", true, false, extOff},
		{"http://app.localhost:3000/", true, false, extOff},
		{"http://[::1]:8080/", true, false, extOff},
		{"http://0.0.0.0:8080/", true, false, extOff},
		// Its files: a file artifact comes over FTPS; any other path is not served.
		{"file:///Users/me/report.html", true, true, extArtifact},
		{"file:///Users/me/report.html", true, false, extOff},
		// What the daemon refuses stays refused everywhere.
		{"file:///Users/me/run.command", false, false, extOff},
		{"file:///Users/me/run.command", true, true, extOff},
		{"javascript:alert(1)", false, false, extOff},
		{"ms-msdt:/id", false, false, extOff},
		{"about:blank", true, false, extOff},
		{"", false, false, extOff},
	}
	for _, tc := range cases {
		got := planExternal(tc.raw, tc.remote, tc.fileCard, "Mac Studio")
		if got.act != tc.act {
			t.Errorf("planExternal(%q, remote=%v, file=%v) = %v, want %v (%q)", tc.raw, tc.remote, tc.fileCard, got.act, tc.act, got.why)
		}
		if got.act == extOff && got.why == "" {
			t.Errorf("planExternal(%q): a dead button says why", tc.raw)
		}
		if tc.remote && got.act != extOpen && !strings.Contains(got.why, "Mac Studio") && m17CanonicalExternalURL(tc.raw) != "" {
			t.Errorf("planExternal(%q): names the machine, got %q", tc.raw, got.why)
		}
	}
}

// The plan only narrows m17CanonicalExternalURL (= external-url.ts ·
// canonicalExternalUrl, the daemon's own list): what it opens is that href, and
// only http, https or file.
func TestPlanExternalNeverWidensTheDaemonsList(t *testing.T) {
	raws := []string{
		"https://a.example/", "http://x.test:81/p", "HTTPS://A.EXAMPLE/X", "ht\ntps://evil.example/",
		"file:///a/b.pdf", "file:///a/b.exe", "file:///a/b.app", "file://host/share/x.html", "smb://host/x",
		"mailto:a@b.c", "vscode://x", "data:text/html,hi", "javascript:x", "http://127.0.0.1:1/", "  https://t.example/ ",
	}
	for _, raw := range raws {
		for _, remote := range []bool{false, true} {
			for _, file := range []bool{false, true} {
				p := planExternal(raw, remote, file, "")
				canon := m17CanonicalExternalURL(raw)
				if canon == "" && p.act != extOff {
					t.Errorf("%q (remote=%v file=%v): the daemon refuses it, the plan %v", raw, remote, file, p.act)
				}
				if p.act == extOpen {
					if p.href != canon {
						t.Errorf("%q: opens %q, not the canonical %q", raw, p.href, canon)
					}
					if !strings.HasPrefix(p.href, "http://") && !strings.HasPrefix(p.href, "https://") && !strings.HasPrefix(p.href, "file://") {
						t.Errorf("%q: opens a %q", raw, p.href)
					}
					if remote && strings.HasPrefix(p.href, "file:") {
						t.Errorf("%q: a far machine's path opened here as a path", raw)
					}
				}
			}
		}
	}
}

// A file on another computer is never handed to the system, however its address is written
// (external-url.test.ts has the same list): on Windows a look at \\host\share reaches out to
// that host.
func TestAFileOnAnotherComputerIsNeverHandedOver(t *testing.T) {
	for _, raw := range []string{
		"file:////server/share/x.html",
		"file://///server/share/x.html",
		"file://server/share/x.html",
		`file:///\\server\share\x.html`,
		`file:\\server\share\x.html`,
		"file:///%2F%2Fserver/share/x.html",
		"file:///%5C%5Cserver%5Cshare%5Cx.html",
		"file:///%2f%5cserver/share/x.html",
	} {
		if got := m17CanonicalExternalURL(raw); got != "" {
			t.Errorf("m17CanonicalExternalURL(%q) = %q, want none", raw, got)
		}
		if p := planExternal(raw, false, false, ""); p.act != extOff || p.why == "" {
			t.Errorf("planExternal(%q) = %v (%q), want a dead button that says why", raw, p.act, p.why)
		}
	}
	// A file of this computer, named with its own host or a drive, still opens.
	for raw, want := range map[string]string{
		"file://localhost/tmp/report.html": "file:///tmp/report.html",
		"file:///C:/reports/q3.html":       "file:///C:/reports/q3.html",
		"file:///tmp/a%20b/report.html":    "file:///tmp/a%20b/report.html",
	} {
		if got := m17CanonicalExternalURL(raw); got != want {
			t.Errorf("m17CanonicalExternalURL(%q) = %q, want %q", raw, got, want)
		}
	}
}

type remoteOpenSource struct{ source.Source }

type localOpenSource struct {
	source.Source
	source.LaunchSettings
}

// The button's press, on the console (a card of another machine) and on the desktop.
func TestRunExternalOnTheConsoleAndTheDesktop(t *testing.T) {
	var opened, artifacts []string
	oldOpen, oldArt := externalOpener, externalArtifact
	externalOpener = func(h string) { opened = append(opened, h) }
	externalArtifact = func(_ *Store, id, name string) { artifacts = append(artifacts, id+"/"+name) }
	defer func() { externalOpener, externalArtifact = oldOpen, oldArt }()

	console := &Store{src: remoteOpenSource{}, PathDesktop: "Mac Studio"}
	desk := &Store{src: localOpenSource{}}
	page := &Card{ID: "b1", Kind: "browser"}
	file := &Card{ID: "f1", Kind: "browser", File: &CardFile{Name: "report.html"}}

	press := func(s *Store, card *Card, raw string) bool { return s.runExternal(s.externalPlanFor(card, raw), card) }

	if !press(console, page, "https://example.com/") || len(opened) != 1 || opened[0] != "https://example.com/" {
		t.Fatalf("console, web page: opened %v", opened)
	}
	if press(console, page, "http://127.0.0.1:5173/") || len(opened) != 1 {
		t.Fatalf("console, the far Mac's loopback: must not open this device's port; opened %v", opened)
	}
	if press(console, page, "file:///Users/me/report.html") || len(opened) != 1 {
		t.Fatalf("console, a far path: opened %v", opened)
	}
	if !press(console, file, "file:///Users/me/report.html") || len(artifacts) != 1 || artifacts[0] != "f1/report.html" || len(opened) != 1 {
		t.Fatalf("console, a file artifact: want the sheet (FTPS), got artifacts %v opened %v", artifacts, opened)
	}
	if !press(desk, page, "http://127.0.0.1:5173/") || opened[len(opened)-1] != "http://127.0.0.1:5173/" {
		t.Fatalf("desktop, its own loopback: opened %v", opened)
	}
	if !press(desk, file, "file:///Users/me/report.html") || opened[len(opened)-1] != "file:///Users/me/report.html" || len(artifacts) != 1 {
		t.Fatalf("desktop, its own file: opened %v artifacts %v", opened, artifacts)
	}
}

// The console's Save: the sheet offers it off a phone, the js build included.
func TestArtifactSaveOfferedOffAPhone(t *testing.T) {
	a := &artifactSheet{phase: "ready", payload: artifactPayload{Kind: "file", Name: "r.pdf"}}
	if a.canSave() == onPhone {
		t.Fatalf("canSave = %v on phone=%v", a.canSave(), onPhone)
	}
	if downloadMime("") != "application/octet-stream" || downloadMime("application/pdf") != "application/pdf" {
		t.Fatal("downloadMime")
	}
}
