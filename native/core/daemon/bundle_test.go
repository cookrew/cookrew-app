//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A shipped bundle is known by cookrewd beside the executable and app.asar in its Resources;
// its live daemon takes the Electron app's userData, its isolated one the sandbox's.
func TestBundleOf(t *testing.T) {
	// BundleOf resolves the executable's links, and a Mac's TMPDIR is one (/var → /private/var).
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	contents := filepath.Join(root, "Cookrew.app", "Contents")
	exe := filepath.Join(contents, "MacOS", "Cookrew")
	os.MkdirAll(filepath.Join(contents, "MacOS"), 0o755)
	os.MkdirAll(filepath.Join(contents, "Resources"), 0o755)
	os.WriteFile(exe, nil, 0o755)
	if _, ok := BundleOf(exe); ok {
		t.Fatal("a bundle with no cookrewd and no asar")
	}
	os.WriteFile(filepath.Join(contents, "MacOS", RuntimeName), nil, 0o755)
	os.WriteFile(filepath.Join(contents, "Resources", "app.asar"), nil, 0o644)
	b, ok := BundleOf(exe)
	if !ok || !strings.HasSuffix(b.Entry, "Cookrew.app/Contents/Resources/app.asar/out/daemon/index.js") || filepath.Base(b.Runtime) != RuntimeName {
		t.Fatalf("bundle %+v %v", b, ok)
	}
	if b.Root != filepath.Join(contents, "Resources", "app.asar") {
		t.Fatalf("an asar bundle's root: %s", b.Root)
	}
	// The plain-node layout (mygo-graft.cjs): Resources/app is the app, and wins over an asar.
	if err := os.MkdirAll(filepath.Join(contents, "Resources", "app", "out", "daemon"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, ok := BundleOf(exe); !ok {
		t.Fatal("an app folder without its entry hides the asar")
	} else if b2, _ := BundleOf(exe); b2.Root != filepath.Join(contents, "Resources", "app.asar") {
		t.Fatalf("an app folder with no entry was taken: %+v", b2)
	}
	os.WriteFile(filepath.Join(contents, "Resources", "app", "out", "daemon", "index.js"), nil, 0o644)
	folder, ok := BundleOf(exe)
	if !ok || folder.Root != filepath.Join(contents, "Resources", "app") || !strings.HasSuffix(folder.Entry, "Contents/Resources/app/out/daemon/index.js") {
		t.Fatalf("folder bundle %+v %v", folder, ok)
	}
	if live, _ := folder.Live(); !live.Scrub || !hasEnv(live.Env, "COOKREWD_APP_ROOT="+folder.Root) {
		t.Fatalf("the live daemon is not scrubbed or not rooted at the folder: %+v", live)
	}
	os.Remove(filepath.Join(contents, "Resources", "app.asar"))
	if _, ok := BundleOf(exe); !ok {
		t.Fatal("a folder bundle needs no asar")
	}
	if _, ok := BundleOf(filepath.Join(root, "bin", "native")); ok {
		t.Fatal("a checkout's binary taken for a bundle")
	}
	live, err := b.Live()
	home, _ := os.UserHomeDir()
	if err != nil || live.UserData != filepath.Join(home, "Library", "Application Support", "cookrew") || live.Clean || !hasEnv(live.Env, "COOKREWD_RELEASE=1") {
		t.Fatalf("live %+v %v", live, err)
	}
	iso, err := b.Isolated(filepath.Join("/tmp", "crn-bt"), 18799)
	if err != nil {
		t.Skip(err) // herdr on the isolated PATH: Isolated refuses, as it should
	}
	defer os.RemoveAll("/tmp/crn-bt")
	if iso.Runtime != b.Runtime || iso.Entry != b.Entry || iso.Dir != b.Resources || !iso.Clean || hasEnv(iso.Env, "COOKREWD_RELEASE=1") || !strings.HasPrefix(iso.UserData, "/tmp/crn-bt") {
		t.Fatalf("isolated %+v", iso)
	}
}

func hasEnv(env []string, kv string) bool {
	for _, e := range env {
		if e == kv {
			return true
		}
	}
	return false
}

// The side copy runs beside the app in use with no herdr server (host-claim.ts): herdr keeps
// a session's state by its name under HOME, which the side copy shares, so its own socket
// did not make the session its own — on 12-03 each side server came up holding the app in
// use's panes and outlived the copy. Its socket path stays its own all the same.
func TestSideRunsWithoutHerdr(t *testing.T) {
	b := Bundle{
		Resources: "/x/Cookrew MyGo.app/Contents/Resources",
		Runtime:   "/x/Cookrew MyGo.app/Contents/MacOS/" + RuntimeName,
		Entry:     "/x/Cookrew MyGo.app/Contents/Resources/app/out/daemon/index.js",
		Root:      "/x/Cookrew MyGo.app/Contents/Resources/app",
	}
	base := t.TempDir()
	side, err := b.Side(base)
	if err != nil {
		t.Fatal(err)
	}
	for _, kv := range []string{
		"COOKREW_MULTIPLEXER=direct",
		"COOKREW_HOME=" + filepath.Join(base, "cookrew"),
		"HERDR_SOCKET_PATH=" + filepath.Join(base, "herdr", "cookrew.sock"),
	} {
		if !hasEnv(side.Env, kv) {
			t.Errorf("the side copy's environment has no %s: %q", kv, side.Env)
		}
	}
	if side.UserData != filepath.Join(base, "userdata") {
		t.Errorf("side userData %s", side.UserData)
	}
}

// The shipped daemon runs on a plain node, which has no fuses: what would run code in it
// before its own is not handed down from the person's environment.
func TestScrubbed(t *testing.T) {
	got := scrubbed([]string{"PATH=/bin", "NODE_OPTIONS=--require /tmp/x.js", "NODE_PATH=/tmp", "NODE_OPTIONSX=1", "NODE_EXTRA_CA_CERTS=/ca.pem", "NODE_REPL_EXTERNAL_MODULE=/m"})
	want := []string{"PATH=/bin", "NODE_OPTIONSX=1", "NODE_EXTRA_CA_CERTS=/ca.pem"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("scrubbed %q", got)
	}
}
