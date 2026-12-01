//go:build !js

package main

import (
	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/update"
)

// shellUpdater is the installer of a desktop app run from its bundle; off a
// bundle (go tool mygo dev) there is nothing to replace.
func shellUpdater() app.AppUpdater {
	in := update.Running()
	if in.Bundle == "" {
		return nil
	}
	return in
}
