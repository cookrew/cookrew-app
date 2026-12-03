//go:build !js

package main

import "time"

// TOUCH ID, ASKED OF THE APP (core/shell · TouchID): the daemon's main asked
// Electron's systemPreferences for it, and under MyGo the daemon is a plain
// process with no identity to present — so the lock's USE TOUCH ID, the
// account's switch and remote control's confirmation ask here.

// touchIDLimit is how long the system's sheet waits for a finger before it is
// taken back; the daemon waits a little longer (electron-shim.ts · TOUCH_ID_ASK_MS).
const touchIDLimit = 90 * time.Second

// The outcomes ta_prompt answers (touchid_darwin_cgo.go), in order.
const (
	touchIDApproved = iota
	touchIDRefused
	touchIDCancelled
	touchIDUnavailable
)

// touchIDWords is an outcome as the daemon reads it.
func touchIDWords(outcome int) string {
	switch outcome {
	case touchIDApproved:
		return "approved"
	case touchIDCancelled:
		return "cancelled"
	case touchIDUnavailable:
		return "unavailable"
	default:
		return "refused"
	}
}

// TouchIDAvailable is canPromptTouchID for this app.
func (n *nShell) TouchIDAvailable() bool { return touchIDAvailable() }

// TouchID draws the system's sheet with reason ("Cookrew is trying to <reason>").
func (n *nShell) TouchID(reason string) string { return touchIDPrompt(reason, touchIDLimit) }
