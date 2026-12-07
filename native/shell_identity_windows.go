//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/daemon"
	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE APP'S OWN NAME ON WINDOWS (core/shell · Identity). The daemon's process
// is cookrewd.exe, the Node beside the app; the app is Cookrew.exe. Windows has
// no grant list to name it in (no TCC), so what matters is what the daemon does
// with it: an installed app restarts itself (remote-probe.ts · restart: self),
// and its path is the one to run again.
//
// Installed means the folder W1's layout names (core/daemon · BundleOf): the
// app beside its daemon's runtime and resources, which is also what decides
// that this app runs the bundle's own daemon. Its name is the executable's, as
// Start, the taskbar and Task Manager show it. Bundle stays empty: Windows has
// no bundle identifier to report, and the daemon reads none from here.
func (n *nShell) Identity() shell.Identity {
	exe, err := os.Executable()
	if err != nil {
		return shell.Identity{Name: "Cookrew"}
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return windowsIdentity(exe, func(exe string) bool { _, ok := daemon.BundleOf(exe); return ok })
}

func windowsIdentity(exe string, installed func(string) bool) shell.Identity {
	id := shell.Identity{Name: "Cookrew", Exe: exe}
	if installed(exe) {
		if name := strings.TrimSuffix(filepath.Base(exe), filepath.Ext(exe)); name != "" {
			id.Name = name
		}
		id.Packaged = true
	}
	return id
}
