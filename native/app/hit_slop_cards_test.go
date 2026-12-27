package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// pressOf is where the key named name takes its press, on the screen or scrolled out of it: the
// largest thing so named, as a key's words inside it bear its name too (a name ending in a
// space: whose name begins with it).
func pressOf(t *testing.T, tt *ui.Tester, name string) ui.AccessInfo {
	t.Helper()
	var at ui.AccessInfo
	found := false
	for _, n := range tt.AccessAll() {
		if n.Name != name && !(strings.HasSuffix(name, " ") && strings.HasPrefix(n.Name, name)) {
			continue
		}
		if !found || n.Bounds.W*n.Bounds.H > at.Bounds.W*at.Bounds.H {
			at, found = n, true
		}
	}
	if !found {
		t.Fatalf("nothing named %q: %q", name, tt.Texts())
	}
	return at
}

// A place a room can live is drawn as a card, and the card is the key, on every way in: its
// press reaches the card's edges through its padding. Only the row inside it took a press:
// 33 high in a card of 51, and a press in the card's margin did nothing.
func TestARoomsPlaceIsPickedAnywhereOnItsCardOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		if sw.nested() && sw.member() {
			return // a member's sandbox stands over the window's dock: no room is made from there
		}
		// The dock is the window's, whichever machine is entered in it.
		s, tt := sw.win, sw.tt
		s.openRoom()
		sw.settle()
		room := s.adock.room
		if room == nil {
			t.Fatal("the new room's page did not open")
		}
		at := pressOf(t, tt, "A computer").Bounds
		if at.H < fingerFloor {
			t.Errorf("a place's card takes its press %v high", at.H)
		}
		// Its corner, in what was the card's padding.
		tt.ClickAt(at.X+2, at.Y+2)
		sw.settle()
		if room.where != "computer" {
			t.Fatalf("a press in the corner of A computer's card left the room %q", room.where)
		}
	})
}

// Under a finger the lists that stand row on row are a finger high, on every way in (an
// agent's menu), and a turn's chips take their press into the gaps over and under them.
func TestRowsAndChipsHoldAFingerOnEverySource(t *testing.T) {
	asShipped(t)
	underAFinger(t)
	onEverySource(t, 390, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		setFaceLook(mobileInk(InkOf("ink", false), 390))
		sw.settle()
		for _, name := range []string{"Open artifact: Main display", "Open artifact: iPhone 17 Pro"} {
			if r := pressOf(t, tt, name).Bounds; r.H < 28 {
				t.Errorf("%q takes its press %v high", name, r.H)
			}
		}
		a, _ := chatTwoAgents(t, s)
		s.openCardMenu(a.ID, 60, 120)
		sw.settle()
		if r := pressOf(t, tt, "RENAME ").Bounds; r.H < fingerFloor {
			t.Errorf("a row of an agent's menu is %v high", r.H)
		}
	})
}
