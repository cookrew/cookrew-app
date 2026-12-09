package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE PAGE STAYS INSIDE A PHONE'S BARS (owner 12-09, S24: the dock half under the gesture
// bar on every page of a machine). The root pads itself by the insets; the page must be laid
// out in what is left, so the dock's bottom stands clear of the gesture bar.
func TestThePageStaysInsideAPhonesBars(t *testing.T) {
	const w, h, top, bottom = 390, 844, 37, 24
	s, settle := p6Store(t, StopAgents)
	tt := ui.NewTester(s.View, w, h)
	tt.SetInsets(top, 0, bottom, 0)
	tt.Frame()
	settle()
	tt.Frame()
	r, ok := tt.Find("Zoom out")
	if !ok {
		t.Fatalf("no dock: %q", tt.Texts())
	}
	if r.Y+r.H > h-bottom+0.5 {
		t.Fatalf("the dock's way back ends at %.1f, under the %d-high gesture bar (window %d)", r.Y+r.H, bottom, h)
	}
	if r.Y+r.H < h-bottom-80 {
		t.Fatalf("the dock ends at %.1f, far above the gesture bar at %d", r.Y+r.H, h-bottom)
	}
}

// THE CARD AND ITS × STAY ON A PHONE (owner 12-09, S24 is 384 wide): at the desk's 1.4 the
// card and the × over its corner were 391 wide.
func TestTheCardFitsAPhone(t *testing.T) {
	for _, vw := range []float64{320, 384, 411} {
		sc := cardScaleFor(vw)
		if seen := cardW*sc + cardOverRight*sc/cardS; seen > vw-2*cardPhoneMargin+0.01 {
			t.Errorf("at %v wide the card and its × take %.1f", vw, seen)
		}
	}
	if cardScaleFor(1180) != cardS {
		t.Errorf("a desk's card is not at %v", cardS)
	}
}

// THE WORKSPACES HEADING KEEPS CLEAR OF THE TOOLS (owner 12-09, S24 384 wide: the screen button
// sat on "8 WORKSPACES" under a long machine name).
func TestTheWorkspacesHeadingClearsTheTools(t *testing.T) {
	const w, h = 384, 820
	s, settle := p6Store(t, StopWorkspaces)
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		t.Fatal("no machine in the fixture")
	}
	m.Snapshot.Machine.Name = "MacBook Pro · TenonWorkspace-4651"
	tt := ui.NewTester(s.View, w, h)
	tt.Frame()
	settle()
	tt.Frame()
	for _, said := range tt.Texts() {
		if len(said) > 10 && said[len(said)-10:] == "WORKSPACES" || said == "1 WORKSPACE" {
			r, _ := tt.Find(said)
			if r.X+r.W > w-12-44-8+0.5 {
				t.Fatalf("%q ends at %.1f, under the tools from %d", said, r.X+r.W, w-12-44)
			}
			return
		}
	}
	t.Fatalf("no workspace count: %q", tt.Texts())
}

// THE DEVICES CANVAS STARTS UNDER ITS DOOR ON A PHONE (owner 12-09, S24: "+ New device" sat on
// the first machine): fitted to the whole canvas, a phone's column of machines began at its top.
func TestTheDevicesCanvasLeavesTheDoorsRow(t *testing.T) {
	for _, count := range []int{1, 2, 3} {
		place := dcCanvasOf(count, true, 384, 640)
		p := place.at[0]
		if top := place.K.Y(p.Y - place.fh/2); top < dcDoorRoom-0.5 {
			t.Errorf("with %d tiles the first machine's top is %.1f, under the door's row (%d)", count, top, dcDoorRoom)
		}
	}
	desk := dcCanvasOf(2, false, 1180, 700)
	if top := desk.K.Y(desk.at[0].Y - desk.fh/2); top < 0 {
		t.Errorf("a desk's first machine starts at %.1f", top)
	}
}

// A PHONE'S MACHINES LEAVE THEIR CAPTIONS ROOM (owner 12-09, S24: a readable caption ran under
// the next machine's frame), and the bar's stops fit the screen.
func TestAPhonesMachinesLeaveTheirCaptionsRoom(t *testing.T) {
	place := dcCanvasOf(3, true, 384, 640)
	K := place.K
	for i := 1; i < len(place.at); i++ {
		prevBottom := K.Y(place.at[i-1].Y+place.fh/2) + K.S*44 + dcCaptionPx
		if top := K.Y(place.at[i].Y - place.fh/2); top < prevBottom-0.5 {
			t.Errorf("machine %d starts at %.1f, inside the caption above (to %.1f)", i, top, prevBottom)
		}
	}
	if place.contentH <= 640-dcBarRoom {
		t.Logf("(three machines fit without scrolling: %.0f)", place.contentH)
	}
}
