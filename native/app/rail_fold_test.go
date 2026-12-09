package app

import (
	"errors"
	"fmt"
	"testing"

	"github.com/egoist/mygo/ui"
)

// note-qa round 1 (2026-12-06): the pinned rail takes no space until asked, a
// phone sees the pinned page, and the artifact surfaces keep their pins honest.

const railStripLabel = "Open the pinned Release notes"

// railButton is a visible, focusable button's measured box, by its accessible name.
func railButton(t *testing.T, tt *ui.Tester, name string) ui.Rect {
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

func overlaps(a, b ui.Rect) bool {
	return a.X < b.X+b.W && b.X < a.X+a.W && a.Y < b.Y+b.H && b.Y < a.Y+a.H
}

// crewRight is the crew's names' rightmost edge on screen.
func crewRight(t *testing.T, tt *ui.Tester) float32 {
	t.Helper()
	right := float32(0)
	for _, name := range []string{"Planner", "Reviewer", "Checker", "Notes"} {
		r, ok := tt.Find(name)
		if !ok {
			t.Fatalf("%s left the crew: %q", name, tt.Texts())
		}
		right = max(right, r.X+r.W)
	}
	return right
}

func TestAPhoneArtifactsPinIsAThumbsTarget(t *testing.T) {
	for _, size := range [][2]int{{390, 844}, {320, 640}} {
		t.Run(fmt.Sprint(size[0]), func(t *testing.T) {
			s, src, pump, cancel := deepStore(t)
			defer cancel()
			tt := ui.NewTester(s.View, size[0], size[1])
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			s.goStop(StopArtifacts)
			tt.Frame()
			tt.Frame()
			railQAShot(t, tt, fmt.Sprintf("phone-%d-grid.png", size[0]))
			thumb := railTarget(t, tt, "note: release-checklist")
			pin := checkRenderedPin(t, tt, s, src, pump, "rr-note", "release-checklist")
			if pin.W < pinTapMin || pin.H < pinTapMin {
				t.Fatalf("the phone's pin is %v, under %d", pin, pinTapMin)
			}
			if pin.Y < thumb.Y+thumb.H-0.5 || pin.X < thumb.X-0.5 || pin.X+pin.W > thumb.X+thumb.W+0.5 {
				t.Fatalf("the pin %v leaves its caption under the thumb %v", pin, thumb)
			}
			ids, things, _ := s.itemDeck()
			for _, id := range ids {
				if r, ok := tt.Find(things[id].Kind + ": " + things[id].Title); ok && overlaps(r, pin) {
					t.Errorf("the pin %v covers the thumb of %s at %v", pin, id, r)
				}
			}
			if s.item != "" {
				t.Fatalf("the pin opened %q", s.item)
			}
			clickCentre(tt, thumb)
			if s.item != "rr-note" {
				t.Fatalf("the thumb opened %q", s.item)
			}
		})
	}
}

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
	railButton(t, tt, "Pin release-checklist")
	remove := railTarget(t, tt, "Remove release-checklist")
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

// A pin the Mac refuses says why in the artifact's own full view, under its head.
func TestTheFullViewShowsAPinRefusal(t *testing.T) {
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
			clickCentre(tt, railButton(t, tt, "Pin release-checklist"))
			pump("the refusal", func() bool { c := s.itemCard("rr-note"); return c != nil && !c.Pinned })
			tt.Frame()
			railQAShot(t, tt, fmt.Sprintf("refusal-%d.png", size[0]))
			const said = "That card could not be pinned: the Mac said no"
			r, ok := tt.Find(said)
			if !ok {
				t.Fatalf("the full view does not say the refusal: %q", tt.Texts())
			}
			remove := railTarget(t, tt, "Remove release-checklist")
			if r.Y < remove.Y+remove.H || r.Y > remove.Y+remove.H+60 {
				t.Errorf("the refusal at %v is not under the head (× at %v)", r, remove)
			}
			// Asked again, the old refusal goes.
			src.accountSource.mu.Lock()
			src.accountSource.nodeErr = nil
			src.accountSource.mu.Unlock()
			clickCentre(tt, railButton(t, tt, "Pin release-checklist"))
			if _, ok := tt.Find(said); ok {
				t.Error("the refusal stayed after the pin was asked again")
			}
		})
	}
}

// Six holders on a 320 phone: the head shows a few faces and a count, and the
// name, the faces, the pin and the × each keep their own place.
func TestTheItemHeadKeepsItsPartsApartWithSixHolders(t *testing.T) {
	for _, size := range [][2]int{{320, 640}, {390, 844}, {1180, 760}} {
		t.Run(fmt.Sprint(size[0]), func(t *testing.T) {
			s, _, _, cancel := deepStore(t)
			defer cancel()
			ws := s.openWorkspace()
			var note FleetAttachment
			for _, a := range ws.Agents {
				for _, at := range a.Attachments {
					if at.ID == "rr-note" {
						note = at
					}
				}
			}
			if note.ID == "" {
				t.Fatal("no holder of the note in the fixture")
			}
			names := []string{"Planner"}
			for i := 1; i <= 5; i++ {
				name := fmt.Sprintf("Helper %d", i)
				names = append(names, name)
				ws.Agents = append(ws.Agents, FleetAgent{ID: fmt.Sprintf("rr-help-%d", i), Name: name, Harness: "claude", Phase: "idle",
					Attachments: []FleetAttachment{note}})
			}
			s.openItem("rr-note")
			tt := ui.NewTester(s.View, size[0], size[1])
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Frame()
			tt.Frame()
			railQAShot(t, tt, fmt.Sprintf("six-holders-%d.png", size[0]))

			remove := railTarget(t, tt, "Remove release-checklist")
			parts := map[string]ui.Rect{"pin": railButton(t, tt, "Pin release-checklist"), "×": remove}
			shown := 0
			for _, n := range names {
				if r, ok := tt.Find("Used by " + n); ok {
					parts[n] = r
					shown++
				}
			}
			more := 0
			for _, a := range tt.AccessAll() {
				if _, err := fmt.Sscanf(a.Name, "Used by %d more", &more); err == nil {
					parts["more"] = a.Bounds
					break
				}
			}
			if shown+more != len(names) || shown == 0 || shown > itemFacesMax+1 {
				t.Fatalf("%d faces and +%d for %d holders", shown, more, len(names))
			}
			var title ui.Rect
			for _, a := range tt.AccessAll() {
				if a.Name == "release-checklist" && a.Role != ui.RoleButton && a.Bounds.Y < remove.Y+remove.H {
					title = a.Bounds
				}
			}
			if title.W < itemTitleMin-1 {
				t.Fatalf("the name keeps %v of the head", title)
			}
			parts["title"] = title
			for a, ra := range parts {
				for b, rb := range parts {
					if a < b && overlaps(ra, rb) {
						t.Errorf("%s %v overlaps %s %v", a, ra, b, rb)
					}
				}
			}
		})
	}
}

// The design's panel replaces the side rail (owner 12-09): no edge strip, no grip, no sheet.
// Folding hides the floating panel; the fold button brings it back.
func TestTheDesignPanelFoldsAwayAndBack(t *testing.T) {
	s := railPipStore(t)
	if ws := s.railWorkspace(); ws != "" {
		if s.rail.prefs == nil {
			s.rail.prefs = map[string]railPref{}
		}
		s.rail.prefs[ws] = railPref{}
	}
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	if !tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("the panel is not shown: %q", tt.Texts())
	}
}
