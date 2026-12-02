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
	root := t.TempDir()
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
