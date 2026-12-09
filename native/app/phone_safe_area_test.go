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
