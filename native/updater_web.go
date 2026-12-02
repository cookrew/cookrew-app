//go:build js

package main

import "github.com/cookrew/cookrew-app/native/app"

// shellUpdater: a browser page is updated by its machine (machine-session.ts), never by itself.
func shellUpdater() app.AppUpdater { return nil }

// runBundle: a page is no bundle.
func runBundle() string { return "" }

// shellSealer: a browser page has no keychain of its own.
func shellSealer() app.Sealer { return nil }
