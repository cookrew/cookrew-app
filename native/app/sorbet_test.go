package app

import (
	"strings"
	"testing"
)

// sorbetOn turns the flat look on for one test (TestMain keeps the renderer's look).
func sorbetOn(t *testing.T) {
	t.Helper()
	sorbetLook = true
	t.Cleanup(func() {
		sorbetLook = false
		// The last flat frame leaves its face look behind: the next test draws the renderer's faces.
		setFaceLook(InkOf("ink", false))
	})
}

// shippedDeskGeo is the full view's head as the app draws it: TestMain swaps in the renderer's
// for its references after this is read.
var shippedDeskGeo = deskFullGeo

// asShipped draws a test's window as the app ships it: the flat look, the dock at the stage's
// left (it takes its width from the conversation's room) and the full view's own head. A check
// of how much fits at a window's size is only true of the app under it.
func asShipped(t *testing.T) {
	t.Helper()
	sorbetOn(t)
	withDock(t)
	was := deskFullGeo
	deskFullGeo = shippedDeskGeo
	t.Cleanup(func() { deskFullGeo = was })
}

// firstWindowW is the width the app's first window opens at (native/main.go).
const firstWindowW = 1180

// The desk wears the phone's look: the Active card, the flat portraits and the one bar, one
// codebase at every width.
func TestSorbetOnTheDesk(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(1180, 760)
	atRest(t, s, tt)
	// The card names the agent in view (Planner, 1 of 3) rather than the old ACTIVE caption.
	if !findPrefix(tt, "Checker, ") && !findPrefix(tt, "Planner, ") && !findPrefix(tt, "Reviewer, ") || tt.HasText("3 ACTIVE") {
		t.Fatalf("no Active card on the desk: %q", tt.Texts())
	}
	k := mobileInk(InkOf("ink", false), 1180)
	if k.sorbet == nil {
		t.Fatal("the desk did not take the flat look")
	}
	setFaceLook(k)
	t.Cleanup(func() { setFaceLook(InkOf("ink", false)) })
	tt.Frame()
	shot(t, tt, "desk-flat.png")
	if f := FaceOf("rr-planner", "claude", "waiting", false, "regular"); f == nil || !strings.Contains(f.Markup, `viewBox="0 0 108 108"`) {
		t.Fatalf("the desk's face is not a flat portrait: %+v", f)
	}
}

// The ghost card shows the same sliver at every width: −4° on a phone's card, less on a desk's.
func TestSorbetTiltKeepsItsCorner(t *testing.T) {
	if got := sorbetTilt(358); got < -4.01 || got > -3.9 {
		t.Fatalf("phone tilt %v, want about −4", got)
	}
	if got := sorbetTilt(880); got < -1.7 || got > -1.5 {
		t.Fatalf("desk tilt %v, want about −1.6", got)
	}
}
