//go:build !js

package main

import "github.com/cookrew/cookrew-app/native/core/desk"

// THE APP'S OWN HAND (core/shell · Hand, the daemon's $shell:input): on
// Windows, the daemon's gestures as SendInput's events (core/desk). A Mac's
// hand is the daemon's own osascript helper (mac-bridge.ts) and never asks;
// here desk answers that it has none.

// InputState says whether input can land now.
func (n *nShell) InputState() (desk.State, error) { return desk.Session() }

// InputGesture does one gesture on a display, in the points of the frame the
// viewer was shown of it ("" is the primary display).
func (n *nShell) InputGesture(display string, frame desk.Points, g desk.Gesture) error {
	return desk.Perform(display, frame, g)
}
