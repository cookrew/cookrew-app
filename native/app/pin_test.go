package app

import (
	"errors"
	"os"
	"testing"

	"github.com/egoist/mygo/ui"
)

// lastPinPatch is the last node update the source heard for id: its pinned value, and whether there was one.
func lastPinPatch(a *accountSource, id string) (bool, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i := len(a.updated) - 1; i >= 0; i-- {
		if a.updated[i] != id {
			continue
		}
		if v, ok := a.patches[i]["pinned"].(bool); ok {
			return v, true
		}
	}
	return false, false
}

func cardQAShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if os.Getenv("AGENT_RAIL_SHOTS") != "" {
		os.MkdirAll("/tmp/agent-rail-qa", 0o755)
		writePNG(t, "/tmp/agent-rail-qa/"+name, tt.Image())
	}
}

// The artifacts page is gone (owner 12-15): a pin no longer sits on a thumbnail, so the
// page's pin geometry test went with it. The pin on an artifact's card is the one tested here.

func TestItemHeadPinReceivesCoordinateClicks(t *testing.T) {
	for _, tc := range []struct {
		name          string
		width, height int
	}{
		{"desk", 1180, 760},
		{"phone", 390, 844},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, src, pump, cancel := deepStore(t)
			defer cancel()
			s.openItem("rr-note")
			tt := ui.NewTester(s.View, tc.width, tc.height)
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Frame()
			tt.Frame()

			// The head's toolbar (owner 12-20: pin, back, full screen, remove, and no holders' faces).
			remove := cardTarget(t, tt, "Remove release-checklist")
			full := cardTarget(t, tt, "Full screen")
			if _, ok := tt.Find("Used by Planner"); ok {
				t.Fatalf("the card's head still carries its holders' faces: %q", tt.Texts())
			}
			pin := checkRenderedPin(t, tt, s, src, pump, "rr-note", "release-checklist")
			if pin.X+pin.W > full.X || full.X+full.W > remove.X || pin.Y >= remove.Y+remove.H || pin.Y+pin.H <= remove.Y {
				t.Fatalf("pin %v, full screen %v and remove %v should have separate targets in the same row", pin, full, remove)
			}
			if s.item != "rr-note" || s.closing != "" {
				t.Fatalf("pin changed the open item (%q) or opened the removal dialog (%q)", s.item, s.closing)
			}
			tt.ClickAt(remove.X+remove.W/2, remove.Y+remove.H/2)
			if s.closing != "rr-note" || !tt.HasText("Delete this note?") {
				t.Fatalf("remove did not open the note's dialog: %q", tt.Texts())
			}
		})
	}
}

// checkRenderedPin uses measured bounds with the real hit test, starting with the pointer away.
func checkRenderedPin(t *testing.T, tt *ui.Tester, s *Store, src *deepSource, pump func(string, func() bool), id, title string) ui.Rect {
	t.Helper()
	var first ui.Rect
	for _, on := range []bool{true, false} {
		label := "Pin " + title
		if !on {
			label = "Unpin " + title
		}
		tt.Move(1, 1)
		tt.Frame()
		button, ok := tt.AccessByRole(ui.RoleButton, label)
		if !ok || !button.Focusable || button.Offscreen || button.Bounds.W <= 0 || button.Bounds.H <= 0 {
			t.Fatalf("%q is not a visible focusable button at rest: %+v", label, button)
		}
		r := button.Bounds
		if on {
			first = r
		}
		tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
		if card := s.itemCard(id); card == nil || card.Pinned != on {
			t.Fatalf("clicking %q at %v did not set pinned to %t", label, r, on)
		}
		pump(label+" node update", func() bool {
			pinned, ok := lastPinPatch(src.accountSource, id)
			return ok && pinned == on
		})
	}
	return first
}

// A pin the Mac refuses is taken back, and the artifacts say why.
func TestRefusedPinIsTakenBack(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	src.accountSource.mu.Lock()
	src.accountSource.nodeErr = errors.New("the Mac said no")
	src.accountSource.mu.Unlock()
	s.setPinned("rr-browser", true)
	if c := s.itemCard("rr-browser"); c == nil || !c.Pinned {
		t.Fatal("the pin waited for the Mac: the card should take it at once")
	}
	pump("the refusal", func() bool { c := s.itemCard("rr-browser"); return c != nil && !c.Pinned })
	if s.deep.arts.err == "" {
		t.Error("the refusal said nothing")
	}
}
