//go:build !js && !windows

package main

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// THE APP'S OWN NAME (core/shell · Identity). The daemon cannot know it: its
// process is the Electron runtime in the bundle, and the app that holds the
// grants is this one. System Settings lists the bundle's FILE name, so the
// remote desk's "turn it on there" must say Cookrew, not Electron or the app
// that happened to launch the daemon.
func (n *nShell) Identity() shell.Identity {
	exe, err := os.Executable()
	if err != nil {
		return shell.Identity{Name: "Cookrew"}
	}
	dir := bundleDir(exe)
	id := shell.Identity{Name: "Cookrew", Exe: exe}
	if dir != "" {
		id.Name = strings.TrimSuffix(filepath.Base(dir), ".app")
		id.Bundle = plistIdentifier(filepath.Join(dir, "Contents", "Info.plist"))
		id.Packaged = true
	}
	return id
}
