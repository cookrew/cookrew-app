package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The column at the window's top right begins at its own place, and under the head of a card
// that stands in it; a card beside it, or a sheet still rising from the foot, moves nothing.
func TestTheNotesBeginUnderAHeadInTheirWay(t *testing.T) {
	s := &Store{}
	// A window 1180 across and a column 300 wide: the column is from 864 to 1164.
	if got := s.noticeTop(1180, 300); got != noticeTopY {
		t.Fatalf("no card: the column begins at %v", got)
	}
	s.shell.heads = []ui.Rect{{X: 320, Y: 54, W: 400, H: 55}}
	if got := s.noticeTop(1180, 300); got != noticeTopY {
		t.Fatalf("a card left of the column moved it to %v", got)
	}
	s.shell.heads = append(s.shell.heads, ui.Rect{X: 744, Y: 54, W: 420, H: 55})
	if got, want := s.noticeTop(1180, 300), float32(54+55+noticeGap); got != want {
		t.Fatalf("a card's head in the column: it begins at %v, want %v", got, want)
	}
	s.shell.heads = []ui.Rect{{X: 0, Y: 400, W: 1180, H: 55}}
	if got := s.noticeTop(1180, 300); got != noticeTopY {
		t.Fatalf("a sheet still rising moved the column to %v", got)
	}
}

// A toast stands under the head of a card that is at the window's top right, on every kind of
// machine the window shows: over the head it hid all of the card's keys for as long as it
// stayed. With no card there it stands at its own place under the window's bar.
func TestAToastStandsUnderACardsHeadOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		// The toasts are the window's, whichever machine it shows.
		toast := func() ui.Rect {
			t.Helper()
			sw.win.shell.toasts = nil
			sw.win.addEventToast(cookrewEvent{Type: "browser.created", EntityName: "Docs", WorkspaceID: "w", WorkspaceName: "Release"}, time.Now().UnixMilli())
			sw.settle()
			tt.Frame() // a card's place is the last frame's
			return keysOf(t, tt, "Dismiss")["Dismiss"]
		}
		clear := func(what string, note ui.Rect, keys map[string]ui.Rect) {
			t.Helper()
			for label, key := range keys {
				if note.X < key.X+key.W && key.X < note.X+note.W && note.Y < key.Y+key.H && key.Y < note.Y+note.H {
					t.Errorf("%s: the toast %v is over %q %v", what, note, label, key)
				}
			}
		}

		if note := toast(); note.Y != noticeTopY {
			t.Fatalf("no card at the right: the toast is at %v, want %v", note.Y, float32(noticeTopY))
		}

		// An artifact's card docked beside the conversation.
		pinCard(t, s, "rr-browser")
		sw.settle()
		keys := keysOf(t, tt, "Hide Release notes", "Full screen", "Remove Release notes")
		note := toast()
		shelfShot(tt, "toast-under-head-"+fileWord(sw.kind)+".png")
		clear("a docked card", note, keys)
		if note.Y <= noticeTopY {
			t.Fatalf("a docked card: the toast stayed at %v", note.Y)
		}

		// The card hidden: nothing is in the column's way again.
		s.foldPane(true)
		sw.settle()
		if note := toast(); note.Y != noticeTopY {
			t.Fatalf("the card hidden: the toast is at %v, want %v", note.Y, float32(noticeTopY))
		}

		// An agent's card in the conversation's place: its head is a card's head too.
		a, _ := chatTwoAgents(t, s)
		s.openFull(a.ID)
		sw.settle()
		keys = keysOf(t, tt, "Close "+a.Name)
		note = toast()
		clear("an agent in full", note, keys)
		if note.Y <= noticeTopY {
			t.Fatalf("an agent in full: the toast stayed at %v", note.Y)
		}
	})
}
