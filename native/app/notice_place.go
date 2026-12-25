package app

import "github.com/egoist/mygo/ui"

// WHERE THE NOTES AT THE WINDOW'S TOP RIGHT STAND. The event feed's toasts and the cards that
// stay until answered share one column there (event_toast.go, shell_notices.go). A card's head
// stands there too, once a card is at the stage's right: an artifact's beside the conversation,
// an agent's in full. The head's keys are how a card is closed, hidden or taken to full screen,
// and a note over them hid all of them for as long as it stayed. So the column begins under a
// head that is in its way, and under the key that shows a hidden card again.

const (
	noticeTopY  = 60  // the column's own top, under the window's bar
	noticeRight = 16  // the column, in from the window's right
	noticeGap   = 8   // the column under a head's hairline
	noticeNearY = 200 // a head lower than this is not at the window's top (a sheet still rising)
)

// startHeads forgets where the cards' heads stood: each card of this frame says its own.
func (s *Store) startHeads() { s.shell.heads = s.shell.heads[:0] }

// markHead keeps where a card's head stands in the window: sheet is the card's sheet as it was
// placed last frame, rule the head's height in it.
func (s *Store) markHead(sheet ui.Rect, rule float32) {
	s.markKeys(ui.Rect{X: sheet.X, Y: sheet.Y, W: sheet.W, H: min(rule, sheet.H)})
}

// markKeys keeps a place the notes stand under, as it was last frame: a card's head, the key
// of a hidden card. The window's store keeps it, whichever machine the card's own store reads.
func (s *Store) markKeys(place ui.Rect) {
	if place.W <= 0 || place.H <= 0 {
		return // its first frame: the next one knows its place
	}
	owner := s.dockOwner()
	owner.shell.heads = append(owner.shell.heads, place)
}

// noticeTop is where a column width across begins at the top right of a window ww across: its
// own top, or under the keys of a card that stand there.
func (s *Store) noticeTop(ww, width float32) float32 {
	top := float32(noticeTopY)
	left, right := ww-noticeRight-width, ww-noticeRight
	for _, h := range s.shell.heads {
		if h.X < right && h.X+h.W > left && h.Y < noticeNearY {
			top = max(top, h.Y+h.H+noticeGap)
		}
	}
	return top
}
