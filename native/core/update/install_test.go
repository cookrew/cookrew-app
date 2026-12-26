//go:build darwin

package update

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const feedText = `version: 0.6.110
files:
  - url: Cookrew-0.6.110-arm64-mac.zip
    sha512: %s
    size: %d
  - url: Cookrew-0.6.110-arm64.dmg
    sha512: AAAA
    size: 10
  - url: Cookrew-0.6.110-mac.zip
    sha512: %s
    size: %d
path: Cookrew-0.6.110-arm64-mac.zip
sha512: %s
releaseDate: '2026-12-02T00:00:00.000Z'
`

func TestParseFeedAndArchive(t *testing.T) {
	f, err := ParseFeed(strings.NewReader(fmt.Sprintf(feedText, "A", 3, "B", 4, "A")))
	if err != nil {
		t.Fatal(err)
	}
	if f.Version != "0.6.110" || len(f.Files) != 3 || f.Files[0].Size != 3 || f.Path != "Cookrew-0.6.110-arm64-mac.zip" {
		t.Fatalf("%+v", f)
	}
	if a, _ := f.Archive("arm64"); a.URL != "Cookrew-0.6.110-arm64-mac.zip" {
		t.Fatalf("arm64: %+v", a)
	}
	if a, _ := f.Archive("amd64"); a.URL != "Cookrew-0.6.110-mac.zip" {
		t.Fatalf("amd64: %+v", a)
	}
	// A name that leaves the release, or a dmg alone, is no archive.
	bad, _ := ParseFeed(strings.NewReader("version: 1.0.0\nfiles:\n  - url: ../x-arm64.zip\n    sha512: A\n  - url: x.dmg\n    sha512: A\n"))
	if _, err := bad.Archive("arm64"); err == nil {
		t.Fatal("an archive outside the release was taken")
	}
	if _, err := ParseFeed(strings.NewReader("files:\n  - url: a.zip\n")); err == nil {
		t.Fatal("a feed without a version was read")
	}
}

func TestBundleOf(t *testing.T) {
	for exe, want := range map[string]string{
		"/Applications/Cookrew.app/Contents/MacOS/Cookrew": "/Applications/Cookrew.app",
		"/tmp/x/Cookrew 中文.app/Contents/MacOS/cookrew":     "/tmp/x/Cookrew 中文.app",
		"/usr/local/bin/cookrew":                           "",
		"/tmp/a.app/Contents/Resources/x":                  "",
	} {
		if got := BundleOf(exe); got != want {
			t.Errorf("BundleOf(%q) = %q, want %q", exe, got, want)
		}
	}
}

// fakeSigner signs by a marker file in the bundle: Contents/team holds the team.
type fakeSigner struct{}

func (fakeSigner) Describe(_ context.Context, b string) (string, error) {
	team, err := os.ReadFile(filepath.Join(b, "Contents", "team"))
	if err != nil {
		return "", err
	}
	if string(team) == "adhoc" {
		return "Signature=adhoc\nTeamIdentifier=not set\n", nil
	}
	return "Authority=Developer ID Application: Dots Crafts (" + string(team) + ")\nTeamIdentifier=" + string(team) + "\n", nil
}
func (s fakeSigner) Requirement(ctx context.Context, b string) (string, error) {
	d, err := s.Describe(ctx, b)
	return "team " + teamOf(d), err
}
func (s fakeSigner) Satisfies(ctx context.Context, b, req string) error {
	d, err := s.Describe(ctx, b)
	if err != nil || "team "+teamOf(d) != req {
		return errors.New("does not satisfy " + req)
	}
	return nil
}
func (fakeSigner) Info(_ context.Context, b, key string) (string, error) {
	v, err := os.ReadFile(filepath.Join(b, "Contents", key))
	return string(v), err
}

func bundle(t *testing.T, dir, team, id, version string) string {
	t.Helper()
	b := filepath.Join(dir, "Cookrew.app")
	for name, v := range map[string]string{"team": team, "CFBundleIdentifier": id, "CFBundleShortVersionString": version, "MacOS/Cookrew": "binary " + version} {
		p := filepath.Join(b, "Contents", name)
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(v), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return b
}

// zipOf zips a bundle as electron-builder's release does (ditto -c -k --keepParent).
func zipOf(t *testing.T, app string) []byte {
	t.Helper()
	out := filepath.Join(t.TempDir(), "a.zip")
	if b, err := exec.Command("/usr/bin/ditto", "-c", "-k", "--keepParent", app, out).CombinedOutput(); err != nil {
		t.Fatalf("ditto: %v %s", err, b)
	}
	z, _ := os.ReadFile(out)
	return z
}

type release struct {
	feed string
	zip  []byte
	hits []string
}

func serve(t *testing.T, r *release) string {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		r.hits = append(r.hits, q.URL.Path)
		switch q.URL.Path {
		case "/v0.6.110/latest-mac.yml":
			io.WriteString(w, r.feed)
		case "/v0.6.110/Cookrew-0.6.110-arm64-mac.zip", "/v0.6.110/Cookrew-0.6.110-mac.zip":
			w.Write(r.zip)
		default:
			http.NotFound(w, q)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL + "/"
}

type relaunch struct {
	pid           int
	app, leftover string
}

func installer(t *testing.T, root, releases string, relaunched *relaunch) *Installer {
	in := &Installer{
		Bundle: filepath.Join(root, "Cookrew.app"), Signer: fakeSigner{}, Get: httpGet, Unzip: ditto, Swap: swapPaths,
		Relaunch: func(pid int, app, leftover string) error { *relaunched = relaunch{pid, app, leftover}; return nil },
		Arch:     "arm64", Releases: releases,
	}
	return in
}

func publish(t *testing.T, team, id, version string, corrupt bool) *release {
	newApp := bundle(t, t.TempDir(), team, id, version)
	z := zipOf(t, newApp)
	sum := sha512.Sum512(z)
	h := base64.StdEncoding.EncodeToString(sum[:])
	if corrupt {
		z = append(bytes.Clone(z), 0)
	}
	return &release{feed: fmt.Sprintf(feedText, h, len(z), h, len(z), h), zip: z}
}

// A signed build downloads, checks and swaps in the new bundle, and starts it again.
func TestFetchAndInstall(t *testing.T) {
	root := t.TempDir()
	bundle(t, root, "NT8ZMJPJMR", "dev.cookrew.app", "0.6.109")
	r := publish(t, "NT8ZMJPJMR", "dev.cookrew.app", "0.6.110", false)
	var rl relaunch
	in := installer(t, root, serve(t, r), &rl)
	ctx := context.Background()
	if !in.Supported(ctx) {
		t.Fatal("a team-signed bundle cannot update")
	}
	v, err := in.Fetch(ctx, "0.6.110")
	if err != nil || v != "0.6.110" || in.Ready() != "0.6.110" {
		t.Fatalf("fetch: %q %v", v, err)
	}
	// Nothing changed in place until the restart.
	if b, _ := os.ReadFile(filepath.Join(in.Bundle, "Contents", "MacOS", "Cookrew")); string(b) != "binary 0.6.109" {
		t.Fatalf("fetch touched the running app: %q", b)
	}
	if err := in.Install(); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(in.Bundle, "Contents", "MacOS", "Cookrew")); string(b) != "binary 0.6.110" {
		t.Fatalf("installed %q", b)
	}
	if rl.app != in.Bundle || rl.pid != os.Getpid() {
		t.Fatalf("relaunch %+v", rl)
	}
	// The old bundle waits in the work directory beside the app for the relaunch to remove.
	old := filepath.Join(rl.leftover, "app", "Cookrew.app", "Contents", "MacOS", "Cookrew")
	if b, _ := os.ReadFile(old); string(b) != "binary 0.6.109" || filepath.Dir(rl.leftover) != root {
		t.Fatalf("old bundle at %s: %q", rl.leftover, b)
	}
}

func TestRefusals(t *testing.T) {
	for _, c := range []struct {
		name, team, id, version string
		corrupt                 bool
		want                    string
	}{
		{"another team", "ABCDE12345", "dev.cookrew.app", "0.6.110", false, "not signed as this app"},
		{"another app", "NT8ZMJPJMR", "dev.other.app", "0.6.110", false, "not \"dev.cookrew.app\""},
		{"another version", "NT8ZMJPJMR", "dev.cookrew.app", "0.6.108", false, "version"},
		{"a corrupt download", "NT8ZMJPJMR", "dev.cookrew.app", "0.6.110", true, "sha512"},
		{"an ad hoc download", "adhoc", "dev.cookrew.app", "0.6.110", false, "not signed as this app"},
	} {
		t.Run(c.name, func(t *testing.T) {
			root := t.TempDir()
			bundle(t, root, "NT8ZMJPJMR", "dev.cookrew.app", "0.6.109")
			var rl relaunch
			in := installer(t, root, serve(t, publish(t, c.team, c.id, c.version, c.corrupt)), &rl)
			// What did not check out is never run (first_run_test.go).
			in.FirstRun = func(_ context.Context, app string) { t.Errorf("a refused download was run: %s", filepath.Base(app)) }
			if _, err := in.Fetch(context.Background(), "0.6.110"); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("fetch: %v, want %q", err, c.want)
			}
			if in.Ready() != "" || in.Install() == nil {
				t.Fatal("a refused download is ready")
			}
			// Nothing is left next to the app.
			if entries, _ := os.ReadDir(root); len(entries) != 1 {
				t.Fatalf("left behind: %v", entries)
			}
		})
	}
}

// An ad hoc build stays on the release page, as update-install.ts · macSigned says.
func TestAdHocDoesNotInstall(t *testing.T) {
	root := t.TempDir()
	bundle(t, root, "adhoc", "dev.cookrew.app", "0.6.109")
	var rl relaunch
	in := installer(t, root, "http://127.0.0.1:9/", &rl)
	if in.Supported(context.Background()) {
		t.Fatal("an ad hoc build updates itself")
	}
	if _, err := in.Fetch(context.Background(), "0.6.110"); err == nil {
		t.Fatal("an ad hoc build fetched")
	}
}

// The same with the real codesign: an ad hoc signed bundle has no Authority.
func TestRealCodesignAdHoc(t *testing.T) {
	root := t.TempDir()
	app := filepath.Join(root, "Cookrew.app")
	os.MkdirAll(filepath.Join(app, "Contents", "MacOS"), 0o755)
	os.WriteFile(filepath.Join(app, "Contents", "Info.plist"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.cookrew.test</string><key>CFBundleExecutable</key><string>Cookrew</string><key>CFBundleShortVersionString</key><string>0.6.109</string></dict></plist>`), 0o644)
	sh, _ := os.ReadFile("/bin/echo")
	os.WriteFile(filepath.Join(app, "Contents", "MacOS", "Cookrew"), sh, 0o755)
	if b, err := exec.Command("/usr/bin/codesign", "-s", "-", "--force", app).CombinedOutput(); err != nil {
		t.Skipf("codesign: %v %s", err, b)
	}
	in := &Installer{Bundle: app, Signer: codesign{}}
	if in.Supported(context.Background()) {
		t.Fatal("an ad hoc signed bundle updates itself")
	}
	if id, err := (codesign{}).Info(context.Background(), app, "CFBundleIdentifier"); err != nil || id != "dev.cookrew.test" {
		t.Fatalf("Info: %q %v", id, err)
	}
	if req, err := (codesign{}).Requirement(context.Background(), app); err != nil || !strings.Contains(req, "cdhash") {
		t.Fatalf("Requirement: %q %v", req, err)
	}
}

// The swap is one step: both names exist before and after.
func TestSwapPaths(t *testing.T) {
	d := t.TempDir()
	a, b := filepath.Join(d, "a"), filepath.Join(d, "b")
	os.WriteFile(a, []byte("A"), 0o644)
	os.WriteFile(b, []byte("B"), 0o644)
	if err := swapPaths(a, b); err != nil {
		t.Fatal(err)
	}
	if x, _ := os.ReadFile(a); string(x) != "B" {
		t.Fatalf("a = %q", x)
	}
	if x, _ := os.ReadFile(b); string(x) != "A" {
		t.Fatalf("b = %q", x)
	}
}

// holdsAwakeWith names the program a relaunch holds the Mac awake with, for one test.
func holdsAwakeWith(t *testing.T, program string) {
	t.Helper()
	was := keepAwake
	keepAwake = program
	t.Cleanup(func() { keepAwake = was })
}

// The relaunch asks for the Mac to be held awake while the app still runs, for the seconds
// it names: asked for after the app's exit, the hold would begin after the gap it is for.
// See postmortem/2026-12-23-the-mac-went-to-sleep-after-an-update-and-every-agent-stopped.md
func TestRelaunchHoldsTheMacAwakeFromBeforeTheExit(t *testing.T) {
	sleeper := exec.Command("/bin/sleep", "0.6")
	if err := sleeper.Start(); err != nil {
		t.Fatal(err)
	}
	go sleeper.Wait()
	dir := t.TempDir()
	said := filepath.Join(dir, "said")
	// Stands in for caffeinate: writes what it was asked, and whether the app still ran.
	stub := filepath.Join(dir, "awake")
	text := "#!/bin/sh\nif kill -0 " + fmt.Sprint(sleeper.Process.Pid) + " 2>/dev/null; then when=before; else when=after; fi\necho \"$* $when\" > '" + said + ".new'\nmv '" + said + ".new' '" + said + "'\n"
	if err := os.WriteFile(stub, []byte(text), 0o755); err != nil {
		t.Fatal(err)
	}
	holdsAwakeWith(t, stub)
	if err := RelaunchAfter(sleeper.Process.Pid, filepath.Join(dir, "absent", "Cookrew.app"), ""); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if got, err := os.ReadFile(said); err == nil {
			if want := "-i -t " + relaunchAwake + " before\n"; string(got) != want {
				t.Fatalf("the hold was asked as %q, want %q", got, want)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the Mac was never asked to be held awake")
		}
	}
}

// The relaunch waits for the app to exit, then removes the old bundle (and
// opens the app: here one that is not there, so nothing opens).
func TestRelaunchAfterExit(t *testing.T) {
	// A hold that lasts, as caffeinate's does: the relaunch does not wait for it.
	lasting := filepath.Join(t.TempDir(), "awake")
	if err := os.WriteFile(lasting, []byte("#!/bin/sh\nexec /bin/sleep 30\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	holdsAwakeWith(t, lasting)
	sleeper := exec.Command("/bin/sleep", "0.6")
	if err := sleeper.Start(); err != nil {
		t.Fatal(err)
	}
	go sleeper.Wait()
	old := filepath.Join(t.TempDir(), "work")
	os.MkdirAll(filepath.Join(old, "app", "Cookrew.app"), 0o755)
	if err := RelaunchAfter(sleeper.Process.Pid, filepath.Join(t.TempDir(), "absent", "Cookrew.app"), old); err != nil {
		t.Fatal(err)
	}
	time.Sleep(250 * time.Millisecond)
	if _, err := os.Stat(old); err != nil {
		t.Fatal("removed before the app exited")
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if _, err := os.Stat(old); os.IsNotExist(err) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the old bundle outlived the app")
		}
	}
}
