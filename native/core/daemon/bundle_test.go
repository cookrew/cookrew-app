//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// A shipped bundle is known by cookrewd beside the executable and app.asar in its Resources;
// its live daemon takes the Electron app's userData, its isolated one the sandbox's.
func TestBundleOf(t *testing.T) {
	switch runtime.GOOS {
	case "linux":
		t.Skip("the Mac's bundle; Linux's folder is TestLinuxBundleOf")
	case "windows":
		t.Skip("the Mac's .app; Windows' folder is TestBundleOfOnWindows")
	}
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
	// Short (a socket's path must fit) and this process's own: every lane runs
	// this test on the one machine, and a shared name was another's to remove.
	bt := filepath.Join("/tmp", "crn-bt-"+strconv.Itoa(os.Getpid()))
	iso, err := b.Isolated(bt, 18799)
	if err != nil {
		t.Skip(err) // herdr on the isolated PATH: Isolated refuses, as it should
	}
	defer os.RemoveAll(bt)
	if iso.Runtime != b.Runtime || iso.Entry != b.Entry || iso.Dir != b.Resources || !iso.Clean || hasEnv(iso.Env, "COOKREWD_RELEASE=1") || !strings.HasPrefix(iso.UserData, bt) {
		t.Fatalf("isolated %+v", iso)
	}
}

// The Linux build is a folder (mygo-graft-linux.cjs): cookrew, cookrewd beside it, and
// resources/app/out/daemon/index.js. Never an asar, and never a checkout, whose
// resources/ holds no app/.
func TestLinuxBundleOf(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "opt", "cookrew")
	exe := filepath.Join(dir, "cookrew")
	os.MkdirAll(filepath.Join(dir, "resources"), 0o755)
	os.WriteFile(exe, nil, 0o755)
	os.WriteFile(filepath.Join(dir, "resources", "app.asar"), nil, 0o644)
	os.WriteFile(filepath.Join(dir, RuntimeName), nil, 0o755)
	if _, ok := linuxBundleOf(exe); ok {
		t.Fatal("an asar taken for the Linux app: a plain node reads none")
	}
	os.MkdirAll(filepath.Join(dir, "resources", "app", "out", "daemon"), 0o755)
	os.WriteFile(filepath.Join(dir, "resources", "app", "out", "daemon", "index.js"), nil, 0o644)
	b, ok := linuxBundleOf(exe)
	if !ok || b.Runtime != filepath.Join(dir, RuntimeName) || b.Resources != filepath.Join(dir, "resources") ||
		b.Root != filepath.Join(dir, "resources", "app") || b.Entry != filepath.Join(dir, "resources", "app", "out", "daemon", "index.js") {
		t.Fatalf("linux bundle %+v %v", b, ok)
	}
	os.Remove(filepath.Join(dir, RuntimeName))
	if _, ok := linuxBundleOf(exe); ok {
		t.Fatal("a folder with no cookrewd taken for the app")
	}
	os.MkdirAll(filepath.Join(dir, RuntimeName), 0o755)
	if _, ok := linuxBundleOf(exe); ok {
		t.Fatal("a cookrewd folder taken for the runtime")
	}
	if runtime.GOOS == "linux" {
		os.Remove(filepath.Join(dir, RuntimeName))
		os.WriteFile(filepath.Join(dir, RuntimeName), nil, 0o755)
		if got, ok := BundleOf(exe); !ok || got != b {
			t.Fatalf("BundleOf on Linux: %+v %v", got, ok)
		}
		live, err := b.Live()
		want, _ := LiveUserData()
		if err != nil || live.UserData != want || !hasEnv(live.Env, "COOKREWD_RELEASE=1") || !live.Scrub {
			t.Fatalf("live %+v %v", live, err)
		}
	}
}

// The live userData is where the Electron app kept it: Electron's appData, then
// package.json's name (cookrew).
func TestLiveUserData(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", "/tmp/crn-xdg")
	got, err := LiveUserData()
	if err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	want := filepath.Join(home, "Library", "Application Support", "cookrew")
	if runtime.GOOS == "linux" {
		want = "/tmp/crn-xdg/cookrew"
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "linux" {
		if got != want {
			t.Fatalf("live userData %s, want %s", got, want)
		}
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
	got := scrubbed([]string{"PATH=/bin", "NODE_OPTIONS=--require /tmp/x.js", "NODE_PATH=/tmp", "NODE_OPTIONSX=1", "NODE_EXTRA_CA_CERTS=/ca.pem", "NODE_REPL_EXTERNAL_MODULE=/m",
		"NODE_COMPILE_CACHE=/tmp/cache", "NODE_COMPILE_CACHE_PORTABLE=1"})
	want := []string{"PATH=/bin", "NODE_OPTIONSX=1", "NODE_EXTRA_CA_CERTS=/ca.pem", "NODE_COMPILE_CACHE_PORTABLE=1"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("scrubbed %q", got)
	}
}

// The Windows layout (native/WINDOWS.md): Cookrew.exe, cookrewd.exe beside it, and
// the daemon's JavaScript in resources\app (or resources\app.asar). Pure paths, so
// it is checked here too, not only on the runner.
func TestWindowsBundle(t *testing.T) {
	dir := t.TempDir()
	if _, ok := windowsBundle(dir); ok {
		t.Fatal("an empty folder is no bundle")
	}
	os.WriteFile(filepath.Join(dir, "cookrewd.exe"), nil, 0o755)
	if _, ok := windowsBundle(dir); ok {
		t.Fatal("a runtime with no app beside it is no bundle")
	}
	os.MkdirAll(filepath.Join(dir, "resources"), 0o755)
	os.WriteFile(filepath.Join(dir, "resources", "app.asar"), nil, 0o644)
	if b, ok := windowsBundle(dir); !ok || b.Root != filepath.Join(dir, "resources", "app.asar") {
		t.Fatalf("app.asar: %+v %v", b, ok)
	}
	entry := filepath.Join(dir, "resources", "app", "out", "daemon", "index.js")
	os.MkdirAll(filepath.Dir(entry), 0o755)
	os.WriteFile(entry, nil, 0o644)
	b, ok := windowsBundle(dir)
	if !ok || b.Runtime != filepath.Join(dir, "cookrewd.exe") || b.Resources != filepath.Join(dir, "resources") ||
		b.Root != filepath.Join(dir, "resources", "app") || b.Entry != entry {
		t.Fatalf("the folder (it wins over app.asar): %+v %v", b, ok)
	}
}
