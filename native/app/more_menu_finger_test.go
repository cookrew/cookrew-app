package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// Under a finger a row of ⋯'s menu is a finger high, on every way in, and the menu stays
// within a short phone's screen: the rows that do not fit are reached by scrolling it.
func TestMoreMenuRowsHoldAFingerOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	const w, h = 360, 300
	onEverySource(t, w, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), w))
		tt.SetSize(w, h)
		sw.settle()
		s.openMore()
		sw.settle()
		// row is the menu's row of that name, on the screen or scrolled out of it: the last so
		// named is the row, the page under the menu is drawn before it.
		row := func(name string) ui.AccessInfo {
			t.Helper()
			var at ui.AccessInfo
			found := false
			for _, n := range tt.AccessAll() {
				if n.Name == name || strings.HasSuffix(name, " ") && strings.HasPrefix(n.Name, name) {
					at, found = n, true
				}
			}
			if !found {
				t.Fatalf("no row %q: %q", name, tt.Texts())
			}
			return at
		}
		for _, name := range []string{"Connection", "Activity…", "Sounds on", "Skin: ", "Refresh"} {
			if r := row(name).Bounds; r.H < fingerFloor {
				t.Errorf("%q is %v high", name, r.H)
			}
		}
		if last := row("Refresh"); !last.Offscreen && last.Bounds.Y+last.Bounds.H <= h {
			t.Fatalf("the menu's last row stands at %v on a screen %v high: nothing to scroll", last.Bounds, h)
		}
		first := row("Connection").Bounds
		tt.Scroll(first.X+first.W/2, first.Y+first.H/2, 0, 2000)
		sw.settle()
		if last := row("Refresh"); last.Offscreen || last.Bounds.Y+last.Bounds.H > h {
			t.Errorf("scrolled to its end, the menu's last row stands at %v (out of sight: %v) on a screen %v high", last.Bounds, last.Offscreen, h)
		}
	})
}
