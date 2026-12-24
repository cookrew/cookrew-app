package app

import (
	"os"
	"path/filepath"
	"testing"
)

// A phone's artifact is a sheet with a grabber over it (owner 12-24): pulled down far enough and
// let go, it closes and the chat is back; a short pull leaves it open.
func TestAPhonesArtifactSheetIsPulledDown(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 390)
	s.openItem("rr-note")
	settle()
	r, ok := tt.Find("Pull down to close")
	if !ok {
		t.Fatalf("no grabber over the phone's artifact sheet: %q", tt.Texts())
	}
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		writePNG(t, filepath.Join(dir, "sheet-390.png"), tt.Image())
	}
	x, y := r.X+r.W/2, r.Y+r.H/2
	pull := func(by float32) {
		tt.FingerDown(x, y)
		for d := float32(8); d <= by; d += 8 {
			tt.FingerMove(x, y+d)
		}
		tt.FingerUp(x, y+by)
		settle()
	}
	pull(24)
	if s.item != "rr-note" {
		t.Fatalf("a short pull closed the sheet")
	}
	pull(96)
	if s.item != "" {
		t.Fatalf("a long pull left the sheet open: item %q", s.item)
	}
}

// The desk has no grabber: its artifact is not a sheet.
func TestNoGrabberOnTheDesk(t *testing.T) {
	s, tt, settle := mergedDockWorld(t, 1180)
	s.openItem("rr-note")
	settle()
	if _, ok := tt.Find("Pull down to close"); ok {
		t.Fatalf("the desk's artifact has a grabber")
	}
}
