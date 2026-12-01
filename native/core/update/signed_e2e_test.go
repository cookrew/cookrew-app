//go:build darwin

package update

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The installer with the real codesign, over bundles signed as releases are:
// a team identity from this Mac's keychain, under the release's designated
// requirement (resources/designated.mac.rqs: the team alone). Run with the
// native E2E, where an Apple Development or Developer ID identity is present.
func signingIdentity(t *testing.T) string {
	t.Helper()
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	out, _ := exec.Command("/usr/bin/security", "find-identity", "-v", "-p", "codesigning").Output()
	for _, name := range []string{"Developer ID Application", "Apple Development"} {
		if strings.Contains(string(out), "\""+name+": ") {
			return name
		}
	}
	t.Skip("no team signing identity in the keychain")
	return ""
}

func signedBundle(t *testing.T, dir, identity, version string, adhoc bool) string {
	t.Helper()
	app := filepath.Join(dir, "Cookrew.app")
	os.MkdirAll(filepath.Join(app, "Contents", "MacOS"), 0o755)
	os.WriteFile(filepath.Join(app, "Contents", "Info.plist"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.cookrew.update-e2e</string><key>CFBundleExecutable</key><string>Cookrew</string>
<key>CFBundleShortVersionString</key><string>`+version+`</string></dict></plist>`), 0o644)
	bin, _ := os.ReadFile("/bin/echo")
	os.WriteFile(filepath.Join(app, "Contents", "MacOS", "Cookrew"), bin, 0o755)
	rqs, err := os.ReadFile("../../../resources/designated.mac.rqs")
	if err != nil {
		t.Fatal(err)
	}
	args := []string{"--force", "-s", identity, "-r=" + strings.TrimSpace(string(rqs)), app}
	if adhoc {
		args = []string{"--force", "-s", "-", app}
	}
	if b, err := exec.Command("/usr/bin/codesign", args...).CombinedOutput(); err != nil {
		t.Fatalf("codesign: %v %s", err, b)
	}
	return app
}

func TestSignedInstall(t *testing.T) {
	identity := signingIdentity(t)
	for _, c := range []struct {
		name   string
		adhoc  bool
		tamper bool
		want   string // "" installs
	}{
		{"a release signed as the app is", false, false, ""},
		{"an ad hoc download", true, false, "not signed as this app"},
		{"a download changed after signing", false, true, "not signed as this app"},
	} {
		t.Run(c.name, func(t *testing.T) {
			root := t.TempDir()
			old := signedBundle(t, root, identity, "0.6.109", false)
			newApp := signedBundle(t, t.TempDir(), identity, "0.6.110", c.adhoc)
			if c.tamper {
				os.WriteFile(filepath.Join(newApp, "Contents", "MacOS", "Cookrew"), []byte("#!/bin/sh\necho changed\n"), 0o755)
			}
			z := zipOf(t, newApp)
			sum := sha512.Sum512(z)
			h := base64.StdEncoding.EncodeToString(sum[:])
			feed := fmt.Sprintf("version: 0.6.110\nfiles:\n  - url: Cookrew-0.6.110-arm64-mac.zip\n    sha512: %s\n    size: %d\n  - url: Cookrew-0.6.110-mac.zip\n    sha512: %s\n    size: %d\n", h, len(z), h, len(z))
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/latest-mac.yml") {
					io.WriteString(w, feed)
					return
				}
				w.Write(z)
			}))
			defer srv.Close()
			var rl relaunch
			in := &Installer{Bundle: old, Signer: codesign{}, Get: httpGet, Unzip: ditto, Swap: swapPaths,
				Relaunch: func(pid int, app, leftover string) error { rl = relaunch{pid, app, leftover}; return nil },
				Arch:     "arm64", Releases: srv.URL + "/"}
			ctx := context.Background()
			if !in.Supported(ctx) {
				t.Fatal("a team-signed bundle cannot update")
			}
			_, err := in.Fetch(ctx, "0.6.110")
			if c.want != "" {
				if err == nil || !strings.Contains(err.Error(), c.want) {
					t.Fatalf("fetch: %v, want %q", err, c.want)
				}
				if entries, _ := os.ReadDir(root); len(entries) != 1 {
					t.Fatalf("left behind: %v", entries)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := in.Install(); err != nil {
				t.Fatal(err)
			}
			if v, _ := (codesign{}).Info(ctx, old, "CFBundleShortVersionString"); v != "0.6.110" {
				t.Fatalf("installed %q", v)
			}
			// What is in place is still a valid, team-signed app.
			if b, err := exec.Command("/usr/bin/codesign", "--verify", "--deep", "--strict", old).CombinedOutput(); err != nil {
				t.Fatalf("installed app does not verify: %v %s", err, b)
			}
			if rl.app != old {
				t.Fatalf("relaunch %+v", rl)
			}
		})
	}
}
