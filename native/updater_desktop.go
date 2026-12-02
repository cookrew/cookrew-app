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

// runBundle is the running app's .app, "" off a bundle.
func runBundle() string {
	in := update.Running()
	return in.Bundle
}
