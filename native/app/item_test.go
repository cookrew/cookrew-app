package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// An artifact in full: the note reads and saves, the page draws its frame and
// takes clicks bound to it, the pager steps, and back is the artifacts.
func TestItemFullView(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopArtifacts}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// The artifacts page is gone (owner 12-15): the note is opened from the store, as its
	// Shelf row would open it.
	poll("the workspace", func() bool { return s.Workspace != nil })
	s.openItem("rr-note")
	poll("the note", func() bool { return tt.HasText("Double-click to edit") && tt.HasText("NOTE") })
	if !tt.HasText("Ship when every box is ticked.") {
		t.Errorf("note body: %q", tt.Texts())
	}
	r, _ := tt.Find("Note: release-checklist")
	tt.ClickAt(r.X+50, r.Y+40)
	tt.ClickAt(r.X+50, r.Y+40) // the tester counts a second press in place as a double click
	poll("editing", func() bool { return tt.HasText("Esc to save") })
	tt.Key(ui.Cmd, ui.KeyEnd)
	tt.Type("\nDone.")
	tt.Key(0, ui.KeyEscape)
	poll("the save", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.updated) == 1 })

	// The note is the deck's last: the pager stops at its end, as the agents' does
	// (full_card.go · deckArrow), and steps back to the page before it.
	must(tt.Click("Next"))
	tt.Frame()
	if s.item != "rr-note" {
		t.Fatalf("Next at the deck's end went on to %q: the arrows stop, they do not wrap", s.item)
	}
	must(tt.Click("Previous"))
	poll("the page", func() bool { return s.cast != nil && s.cast.frame != nil })
	page := s.item
	r, ok := tt.Find(s.itemCard(page).Name + "'s page")
	if !ok {
		t.Fatalf("no page: %q", tt.Texts())
	}
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	src.mu.Lock()
	sent := append([]map[string]any(nil), src.sentCast...)
	src.mu.Unlock()
	var offer, down bool
	for _, m := range sent {
		switch m["t"] {
		case "viewport-offer":
			offer = true
		case "down":
			down = m["revision"] == 3 && m["frameSeq"] == 1
		}
	}
	if !offer || !down {
		t.Fatalf("sent %v", sent)
	}
	must(tt.Click("Back to artifacts"))
	if s.item != "" || s.cast != nil {
		t.Fatalf("back: item %q", s.item)
	}
}
