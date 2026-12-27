package app

import (
	"github.com/egoist/mygo/ui"
)

// THE PHONE'S PINNED BUTTON SITS IN ITS BAR (owner 12-17, S24: these three blocks of the native
// app made friendlier). A phone has no room to keep the pinned artifact beside the conversation,
// as a desk does (artifact_pane.go): its bar holds a button instead, like the magnifier, and a
// press opens the pinned artifact as its card, the sheet every artifact opens as (owner 12-25:
// one card, no pinned panel of its own). The other pins stand first in the Shelf.

// p6RouteNameLeft is where the workspace's name starts in the phone's bar: after the mark, the
// device step, the / and the workspace's own picture.
const p6RouteNameLeft = 97

// p6RouteRoom is the room a name starting at left has in a bar w wide, up to the buttons that
// stand there now: the bar kept the room of all four, and cut a name beside an empty stretch.
func (s *Store) p6RouteRoom(w, left float32) float32 {
	right := s.p6PhoneSearchRight() + 30
	if s.p6HeaderPinned() != "" {
		right += 8 + 30
	}
	return w - right - 10 - left
}

// p6HeaderPinned is the artifact the phone's bar opens: the pane's own card, "" with none or off the Agents stop.
func (s *Store) p6HeaderPinned() string {
	if s.stop != StopAgents || s.openWorkspace() == nil {
		return ""
	}
	return s.paneDefault()
}

// p6HeaderPins draws the Pinned button right of `right` in the phone's bar, at its row's top
// (the magnifier's), and returns its width (0 when there is nothing pinned).
func (s *Store) p6HeaderPins(c *ui.Context, k Ink, right, top float32) float32 {
	id := s.p6HeaderPinned()
	if id == "" {
		steadyGap(c)
		return 0
	}
	open := s.item == id
	bg := k.Card
	if open {
		bg = k.GoldSoft
	}
	const w = 30
	title := s.titleOfItem(id)
	label := "Open " + title + ", pinned"
	if open {
		label = "Close " + title
	}
	m := hitSlop(c, w, 28, 3, 8)
	tapFeelIn(slopBoxAt(c.Key("header-pins"), right, top, w, 28, m).Focusable().Label(label).OnClick(func() {
		if open {
			s.openItem("")
			return
		}
		// One sheet at a time on a phone: the card takes the screen from the dock
		// and from a role's detail or review.
		s.roles.detail, s.roles.review = nil, nil
		s.adock.open, s.adock.hot = false, false
		s.openItem(id)
	}), k.Ink, k.R(6), m).Children(func() {
		slopFace(ui.Box(c).Size(w, 28).Background(bg).Radius(k.R(6)).Border(1, k.Rule)).Children(func() {
			At(pinGlyph(c, k, k.Seal, 14, true), 8, 6)
		})
	})
	return w
}
