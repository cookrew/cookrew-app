package app

import (
	"errors"
	"fmt"
	"testing"

	"github.com/egoist/mygo/ui"
)

// note-qa round 1 (2026-12-06): the artifact's card keeps its pin honest.

// cardButton is a visible, focusable button's measured box, by its accessible name.
func cardButton(t *testing.T, tt *ui.Tester, name string) ui.Rect {
	t.Helper()
	b, ok := tt.AccessByRole(ui.RoleButton, name)
	if !ok || !b.Focusable || b.Offscreen || b.Bounds.W <= 0 || b.Bounds.H <= 0 {
		t.Fatalf("%q is not a visible focusable button: %+v (%q)", name, b, tt.Texts())
	}
	return b.Bounds
}

func clickCentre(tt *ui.Tester, r ui.Rect) {
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	tt.Frame()
}

// cardTarget is where the element named label stands on the card.
func cardTarget(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q on the card: %q", label, tt.Texts())
	}
	return r
}

// The artifacts page is gone (owner 12-15): a phone's pin no longer sits on a thumbnail,
// so its placement test went with the page. The card's pin is covered below.

// The close sheet is modal: Tab stays among its own buttons, so Space cannot
// pin the card behind it.
func TestTheCloseSheetKeepsTheKeysFromThePinBehind(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	s.openItem("rr-note")
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	cardButton(t, tt, "Pin release-checklist")
	remove := cardTarget(t, tt, "Remove release-checklist")
	clickCentre(tt, remove)
	if s.closing != "rr-note" {
		t.Fatalf("× did not ask (closing %q)", s.closing)
	}
	for i := 0; i < 40; i++ {
		tt.Key(0, ui.KeyTab)
		tt.Frame()
		if tt.Focused("Pin release-checklist") {
			tt.Key(0, ui.KeySpace)
			tt.Frame()
			t.Fatalf("Tab %d reached the pin behind the dialog (pinned now: %v)", i+1, s.itemCard("rr-note").Pinned)
		}
		if !tt.Focused("Cancel") && !tt.Focused("Delete note") {
			t.Fatalf("Tab %d left the dialog", i+1)
		}
	}
	for !tt.Focused("Cancel") {
		tt.Key(0, ui.KeyTab)
		tt.Frame()
	}
	tt.Key(0, ui.KeySpace)
	tt.Frame()
	if s.itemCard("rr-note").Pinned || s.closing != "" {
		t.Fatalf("Space on Cancel: pinned %v, closing %q", s.itemCard("rr-note").Pinned, s.closing)
	}
	// Escape still cancels it, from inside the sheet.
	clickCentre(tt, remove)
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.closing != "" {
		t.Fatalf("Escape did not cancel (closing %q)", s.closing)
	}
}

// A pin the Mac refuses says why on the artifact's own card, under its head.
func TestTheCardShowsAPinRefusal(t *testing.T) {
	for _, size := range [][2]int{{1180, 760}, {390, 844}} {
		t.Run(fmt.Sprint(size[0]), func(t *testing.T) {
			s, src, pump, cancel := deepStore(t)
			defer cancel()
			src.accountSource.mu.Lock()
			src.accountSource.nodeErr = errors.New("the Mac said no")
			src.accountSource.mu.Unlock()
			s.openItem("rr-note")
			tt := ui.NewTester(s.View, size[0], size[1])
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Frame()
			tt.Frame()
			clickCentre(tt, cardButton(t, tt, "Pin release-checklist"))
			pump("the refusal", func() bool { c := s.itemCard("rr-note"); return c != nil && !c.Pinned })
			tt.Frame()
			cardQAShot(t, tt, fmt.Sprintf("refusal-%d.png", size[0]))
			const said = "That card could not be pinned: the Mac said no"
			r, ok := tt.Find(said)
			if !ok {
				t.Fatalf("the card does not say the refusal: %q", tt.Texts())
			}
			remove := cardTarget(t, tt, "Remove release-checklist")
			if r.Y < remove.Y+remove.H || r.Y > remove.Y+remove.H+60 {
				t.Errorf("the refusal at %v is not under the head (× at %v)", r, remove)
			}
			// Asked again, the old refusal goes.
			src.accountSource.mu.Lock()
			src.accountSource.nodeErr = nil
			src.accountSource.mu.Unlock()
			clickCentre(tt, cardButton(t, tt, "Pin release-checklist"))
			if _, ok := tt.Find(said); ok {
				t.Error("the refusal stayed after the pin was asked again")
			}
		})
	}
}
