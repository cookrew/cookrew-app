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
