//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"testing"
	"time"
)

// The daemon learns that its owner is this native app, which answers the shell's
// services as $shell:* (core/shell: notifications, the menu bar item, secrets,
// links, grants, power), from one variable: electron-shim.ts · launch.nativeShell.
// Bundle.Live and Bundle.Side never set it (only Isolated did), so 0.7.0–0.7.3
// shipped a daemon that showed no notification ("electron.Notification.show is
// not available in the daemon"), sealed no secret and heard no link. Launch says
// it now, whatever the options carry: every daemon it starts is this app's.
func TestLaunchTellsTheDaemonItsOwnerIsTheNativeShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a /bin/sh stand-in")
	}
	dir := t.TempDir()
	entry := filepath.Join(dir, "daemon.sh")
	// A stand-in that writes what it was told, then holds the leash (stdin) like entry.ts.
	os.WriteFile(entry, []byte("printf '%s' \"$COOKREWD_SHELL\" > \"$COOKREWD_USER_DATA/shell.txt\"\ncat >/dev/null\n"), 0o700)
	userData := filepath.Join(dir, "userdata")
	// What Bundle.Live hands Launch: the bundle's own variables, none of them the shell's.
	d, err := Launch(Options{Runtime: "/bin/sh", Entry: entry, UserData: userData, Env: []string{"COOKREWD_RELEASE=1"}})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(userData, "shell.txt")
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(file); err == nil || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	d.Stop()
	select {
	case <-d.Exited():
	case <-time.After(5 * time.Second):
		t.Fatal("the stand-in did not end with its leash")
	}
	got, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "native" {
		t.Fatalf("the daemon was told COOKREWD_SHELL=%q; it must hear %s", got, nativeShellEnv)
	}
}

// The name is the shim's, read from its source: a rename on either side fails here
// (the 0.7.0 merge wrote COOKREW_SHELL, which the shim never read).
func TestTheShellVariableIsTheOneTheShimReads(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "src", "main", "daemon", "electron-shim.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`nativeShell:\s*process\.env\.(\w+)\s*===\s*'(\w+)'`).FindSubmatch(src)
	if m == nil {
		t.Fatal("electron-shim.ts no longer reads launch.nativeShell from one variable: change this test with it")
	}
	if shim := string(m[1]) + "=" + string(m[2]); shim != nativeShellEnv {
		t.Fatalf("the shim reads %s, Launch says %s", shim, nativeShellEnv)
	}
}
