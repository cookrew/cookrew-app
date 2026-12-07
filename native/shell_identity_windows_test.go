//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// What the daemon is told on Windows ($shell:identity): an installed app is
// packaged (it restarts itself) and named as Windows lists its executable.
func TestWindowsIdentity(t *testing.T) {
	for _, c := range []struct {
		exe  string
		in   bool
		want shell.Identity
	}{
		{`C:\Users\me\AppData\Local\Programs\Cookrew\Cookrew.exe`, true, shell.Identity{Name: "Cookrew", Exe: `C:\Users\me\AppData\Local\Programs\Cookrew\Cookrew.exe`, Packaged: true}},
		{`D:\Apps\Cookrew Beta\Cookrew Beta.exe`, true, shell.Identity{Name: "Cookrew Beta", Exe: `D:\Apps\Cookrew Beta\Cookrew Beta.exe`, Packaged: true}},
		// A checkout's build (go run, mygo dev): not installed, so main restarts it by hand.
		{`C:\Users\me\AppData\Local\Temp\go-build1\b001\exe\native.exe`, false, shell.Identity{Name: "Cookrew", Exe: `C:\Users\me\AppData\Local\Temp\go-build1\b001\exe\native.exe`}},
	} {
		in := c.in
		if got := windowsIdentity(c.exe, func(string) bool { return in }); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.exe, got, c.want)
		}
	}
}

// This test binary is no installed Cookrew: the answer says so, with its real path.
func TestThisProcessIdentity(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	got := deskShell.Identity()
	if got.Packaged || got.Name != "Cookrew" || got.Bundle != "" || got.Exe != exe {
		t.Fatalf("%+v (exe %s)", got, exe)
	}
}
