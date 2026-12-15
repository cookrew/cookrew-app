package app

import "github.com/egoist/mygo/ui"

// THE SHELF'S PIN (owner 12-15): a row's pin stands at its right end. A mouse
// finds it by hovering the row; a finger, having no hover, swipes the row left
// and the PIN shows under it, as iOS's row actions do. Once pinned, the pin
// always shows, and a press on it unpins.

// shelfPinReveal is how far a finger swipes a Shelf row left to show its PIN.
const shelfPinReveal = 64

// shelfTouch reports whether the Shelf is pressed by a finger: a phone, or a coarse pointer.
func shelfTouch(c *ui.Context) bool {
	return phoneOS || c.Preferences().Pointer == ui.PointerCoarse
}

// shelfSwipeOffset is where row id rests; a row swiped open closes every other.
func (s *Store) shelfSwipeOffset(id string) *ui.Point {
	if s.shelfSwipe == nil {
		s.shelfSwipe = map[string]*ui.Point{}
	}
	off := s.shelfSwipe[id]
	if off == nil {
		off = &ui.Point{}
		s.shelfSwipe[id] = off
	}
	return off
}

// shelfSwipeClose closes every swiped row but keep's.
func (s *Store) shelfSwipeClose(keep string) {
	for id, off := range s.shelfSwipe {
		if id != keep {
			off.X = 0
		}
	}
}

// shelfSwipeRow is an unpinned Shelf row under a finger: swiped left it shows its PIN,
// a press on that pins it; a press on the row opens it, or closes it while swiped.
func (s *Store) shelfSwipeRow(c *ui.Context, k Ink, ws *FleetWorkspace, it chatShelfItem, w float32) {
	id, title := it.t.ID, it.t.Title
	off := s.shelfSwipeOffset(id)
	ui.Box(c.Key("chat-shelf-wrap-" + id)).Width(w).Clip().Children(func() {
		// The PIN lies under the row (an absolute element paints above the flow; ZIndex -1
		// puts it back), and takes no press until the row is swiped off it.
		pin := ui.Column(c.Key("shelf-swipe-pin-" + id)).Absolute().Right(0).Top(0).Bottom(0).Width(shelfPinReveal).ZIndex(-1).
			Background(k.Seal).AlignItems(ui.Center).Justify(ui.Center).Gap(3).Label("Pin " + title)
		if off.X == 0 {
			pin.PassThrough()
		}
		pin.OnClick(func() {
			off.X = 0
			s.setPinned(id, true)
		}).Children(func() {
			pinGlyph(c, k, k.OnSeal, 14, true)
			ui.Text(c, "PIN").Font(Mono).FontSize(9.5).TextColor(k.OnSeal)
		})
		row := ui.Row(c.Key("chat-shelf-"+id)).Width(w).MinHeight(40).AlignItems(ui.Center).Gap(7).Background(k.Paper).
			Label("Open artifact: "+title).
			Draggable(off, ui.DraggableOptions{
				Axis:   ui.Horizontal,
				Bounds: &ui.Rect{X: -shelfPinReveal, W: shelfPinReveal},
				Snap:   ui.Nearest(ui.Point{}, ui.Point{X: -shelfPinReveal}),
			})
		if s.shelfShown(it) {
			row.Radius(k.R(8)).InsetShadow(0, 0, 0, 1.5, k.Seal) // open under the transcript beside it
		}
		if row.Dragging() {
			s.shelfSwipeClose(id)
		}
		row.OnClick(func() {
			if off.X != 0 {
				off.X = 0 // a press on a swiped row closes it
				return
			}
			s.shelfSwipeClose("")
			s.shelfPress(it)
		}).Children(func() {
			s.shelfRowFace(c, k, ws, it, w)
		})
	})
}
