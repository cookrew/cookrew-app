//go:build !js

package main

import (
	"testing"
	"time"
)

// W4: EVERY WAY THE WINDOW CLOSES IS THE NORMAL QUIT (quitsWithTheDaemon): the
// close button, Alt+F4, the taskbar's "Close window" and a logout or shutdown.
// The first three end at App.Quit and main's own stop; the session end has no
// time for that (Windows may end the process as soon as WM_ENDSESSION
// returns), so its mark goes first and the daemon's drain is bounded.
func TestSessionEndQuitsNormally(t *testing.T) {
	var order []string
	var bound time.Duration
	quitting.Store(false)
	quitOnSessionEnd(func() { order = append(order, "mark") }, func(d time.Duration) {
		order = append(order, "drain")
		bound = d
	})
	if len(order) != 2 || order[0] != "mark" || order[1] != "drain" {
		t.Fatalf("the session end did %v: the mark must be written before the daemon's drain", order)
	}
	if !quitting.Load() {
		t.Fatal("the session end did not mark the quit: the daemon's end would read as a crash")
	}
	if bound != sessionDrain || bound > 5*time.Second {
		t.Fatalf("the drain waits %s: Windows counts a slow app as one that blocks the shutdown", bound)
	}
	// Nothing to do, nothing breaks.
	quitOnSessionEnd(nil, nil)
}
