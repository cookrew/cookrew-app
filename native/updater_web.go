//go:build js

package main

import "github.com/cookrew/cookrew-app/native/app"

// shellUpdater: a browser page is updated by its machine (machine-session.ts), never by itself.
func shellUpdater() app.AppUpdater { return nil }
