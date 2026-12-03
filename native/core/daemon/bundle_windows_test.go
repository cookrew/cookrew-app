//go:build windows

package daemon

import (
	"os"
	"path/filepath"
	"testing"
)

// The shipped app on Windows, through BundleOf itself: Cookrew.exe with
// cookrewd.exe beside it and the app in resources\; its live daemon on the
// Electron app's %APPDATA%\Cookrew, its isolated one walled off.
func TestBundleOfOnWindows(t *testing.T) {
	// BundleOf resolves the executable (EvalSymlinks), which spells 8.3 short
	// names out: so does the test, or a runner's %TEMP% (RUNNER~1) never matches.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(dir, "Cookrew.exe")
	os.WriteFile(exe, nil, 0o755)
	if _, ok := BundleOf(exe); ok {
		t.Fatal("an app with no cookrewd.exe beside it")
	}
	os.WriteFile(filepath.Join(dir, windowsRuntimeName), nil, 0o755)
	if _, ok := BundleOf(exe); ok {
		t.Fatal("a cookrewd.exe with no app in resources")
	}
	entry := filepath.Join(dir, "resources", "app", "out", "daemon", "index.js")
	os.MkdirAll(filepath.Dir(entry), 0o755)
	os.WriteFile(entry, nil, 0o644)
	b, ok := BundleOf(exe)
	if !ok || b.Runtime != filepath.Join(dir, windowsRuntimeName) || b.Resources != filepath.Join(dir, "resources") ||
		b.Root != filepath.Join(dir, "resources", "app") || b.Entry != entry {
		t.Fatalf("bundle %+v %v", b, ok)
	}
	live, err := b.Live()
	appData, _ := os.UserConfigDir()
	if err != nil || live.UserData != filepath.Join(appData, "Cookrew") || !live.Scrub || !hasEnv(live.Env, "COOKREWD_APP_ROOT="+b.Root) || !hasEnv(live.Env, "COOKREWD_RELEASE=1") {
		t.Fatalf("live %+v %v", live, err)
	}
	iso, err := b.Isolated(filepath.Join(t.TempDir(), "crw"), 18798)
	if err != nil {
		t.Fatal(err)
	}
	if iso.Runtime != b.Runtime || iso.Entry != b.Entry || iso.Dir != b.Resources || !iso.Clean || hasEnv(iso.Env, "COOKREWD_RELEASE=1") {
		t.Fatalf("isolated %+v", iso)
	}
}
