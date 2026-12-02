package app

import (
	"image"
	"testing"
)

// ErrorBoundary.tsx, App's last line: the panel over a render that threw
// (ref-p7-shots.mjs · crash, the same message as TestShellCrashPanel).
func TestP7ParityCrash(t *testing.T) {
	s := p7Desk(t)
	s.shell.crash = &crashState{message: "the wall fell 🧱"}
	p7Shot(t, "crash", s, image.Rect(0, 0, 1180, 760), 4.5, .06)
	p7Shot(t, "crash", s, image.Rect(280, 290, 900, 490), 4.5, .06) // the words and buttons alone
}
