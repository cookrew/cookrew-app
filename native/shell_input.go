//go:build !js

package main

import (
	"fmt"

	"github.com/cookrew/cookrew-app/native/core/desk"
)

// THE APP'S OWN HAND (core/shell · Hand, the daemon's $shell:input): on
// Windows, the daemon's gestures as SendInput's events (core/desk). A Mac's
// hand is the daemon's own osascript helper (mac-bridge.ts) and never asks;
// here desk answers that it has none.

// InputState says whether input can land now.
func (n *nShell) InputState() (desk.State, error) { return desk.Session() }

// InputGesture does one gesture on a display, in the points of the frame the
// viewer was shown of it ("" is the primary display).
func (n *nShell) InputGesture(display string, frame desk.Points, g desk.Gesture) error {
	mons, err := desk.Monitors()
	if err != nil {
		return err
	}
	mon, ok := desk.Pick(mons, display)
	if !ok {
		return fmt.Errorf("That display is not connected (this PC has %d)", len(mons))
	}
	events, err := desk.Plan(g, frame, mon)
	if err != nil {
		return err
	}
	return desk.Send(events)
}
