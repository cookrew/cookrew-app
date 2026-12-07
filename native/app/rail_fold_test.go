package app

import (
	"errors"
	"fmt"
	"path/filepath"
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

// F1: one press folds the rail to an edge strip and the crew takes the width;
// one press on the strip opens it again, on the same warm page.
func TestTheRailFoldsToAnEdgeStripAndOpens(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	const w, h = 1440, 900
	tt := ui.NewTester(s.View, w, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	pump("the rail's page", func() bool { return s.cast != nil })
	warm := s.cast
	rw := s.todoRailW(w)
	if !railUp(tt) || rw < todoRailMin {
		t.Fatalf("no open rail to fold (width %v): %q", rw, tt.Texts())
	}
	beside := crewRight(t, tt)

	clickCentre(tt, railButton(t, tt, "Fold the pinned rail"))
	railQAShot(t, tt, "fold-strip.png")
	if railUp(tt) {
		t.Fatalf("the folded rail still shows its cards: %q", tt.Texts())
	}
	strip := railButton(t, tt, railStripLabel)
	if strip.W > railStripW+0.5 || strip.X+strip.W < w-0.5 || strip.H < h/2 {
		t.Fatalf("the strip %v is not a slim strip on the right edge", strip)
	}
	if got := s.todoRailW(w); got != railStripW {
		t.Fatalf("folded, the rail still takes %v from the crew", got)
	}
	if right := crewRight(t, tt); right <= beside || float64(right) > w-railStripW {
		t.Fatalf("the crew's right edge %v: beside the rail %v, the strip from %v", right, beside, w-railStripW)
	}

	clickCentre(tt, strip)
	if !railUp(tt) {
		t.Fatalf("a press on the strip did not open the rail: %q", tt.Texts())
	}
	if _, ok := tt.AccessByRole(ui.RoleButton, railStripLabel); ok {
		t.Error("the strip stayed with the rail open")
	}
	if got := s.todoRailW(w); got != rw {
		t.Errorf("opened, the rail is %v wide, want %v", got, rw)
	}
	if s.cast != warm {
		t.Error("folding and opening reconnected the pinned page")
	}
}

// F1: folded or open is the workspace's own, and kept in the prefs file.
func TestTheRailFoldIsRememberedPerWorkspace(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	prefs := filepath.Join(t.TempDir(), "shell-prefs.json")
	s.KeepShellPrefsAt(prefs)
	pinCard(t, s, "rr-browser")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	const room, other = "demo-ws", "demo-ws-1796031256500-1"
	if s.railWorkspace() != room {
		t.Fatalf("the fixture opens %q", s.railWorkspace())
	}
	clickCentre(tt, railButton(t, tt, "Fold the pinned rail"))
	if _, ok := tt.AccessByRole(ui.RoleButton, railStripLabel); !ok {
		t.Fatalf("no strip in %s after folding", room)
	}

	s.open, s.List.ActiveID = other, other // as openCrew switches it
	tt.Frame()
	tt.Frame()
	if s.railWorkspace() != other {
		t.Fatalf("the front did not move to %s", other)
	}
	if !railUp(tt) {
		t.Fatalf("%s's rail took %s's fold: %q", other, room, tt.Texts())
	}

	s.open, s.List.ActiveID = room, room
	tt.Frame()
	tt.Frame()
	if railUp(tt) {
		t.Fatalf("back in %s the rail forgot it was folded", room)
	}
	railButton(t, tt, railStripLabel)

	again := &Store{}
	again.KeepShellPrefsAt(prefs)
	if !again.railPrefOf(room).Folded || again.railPrefOf(other).Folded {
		t.Fatalf("the prefs file kept %+v", again.rail.prefs)
	}
}

// F1 (nice to have): the open rail's left edge drags its width, kept for the workspace.
func TestTheRailGripDragsItsWidth(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-note")
	const w, h = 1440, 900
	tt := ui.NewTester(s.View, w, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	rw := s.todoRailW(w)
	grip, ok := tt.AccessByRole(ui.RoleSeparator, "Resize the pinned rail")
	if !ok || !grip.Focusable || grip.Bounds.W <= 0 {
		t.Fatalf("no focusable grip on the rail's edge: %+v", grip)
	}
	if edge := float32(w - rw); grip.Bounds.X > edge || grip.Bounds.X+grip.Bounds.W < edge {
		t.Fatalf("the grip %v is not on the rail's edge %v", grip.Bounds, edge)
	}
	x, y := grip.Bounds.X+grip.Bounds.W/2, grip.Bounds.Y+grip.Bounds.H/2
	tt.Press(x, y)
	tt.Frame()
	for i := 1; i <= 4; i++ {
		tt.Move(x-float32(i)*20, y)
		tt.Frame()
	}
	tt.Release(x-80, y)
	tt.Frame()
	if got := s.todoRailW(w); got < rw+79 || got > rw+81 {
		t.Fatalf("dragged 80 left, the rail is %v wide (was %v)", got, rw)
	}
	if s.railPrefOf("demo-ws").Width == 0 {
		t.Error("the dragged width was not kept for the workspace")
	}
	// The crew keeps a desk's width however far it is dragged.
	tt.Press(x-80, y)
	tt.Move(10, y)
	tt.Release(10, y)
	tt.Frame()
	if got := s.todoRailW(w); w-got < p6NarrowW {
		t.Fatalf("the rail took %v, leaving the crew a phone's width", got)
	}
}

// F2: a phone sees the pinned page. A tab on the edge, a tap opens it over the
// stage at the full width with its page, and its × gives the crew back.
func TestAPhoneOpensThePinnedRailAsASheet(t *testing.T) {
	for _, size := range [][2]int{{390, 844}, {320, 640}} {
		t.Run(fmt.Sprint(size[0]), func(t *testing.T) {
			s, _, pump, cancel := deepStore(t)
			defer cancel()
			pinCard(t, s, "rr-browser")
			w := float32(size[0])
			tt := ui.NewTester(s.View, size[0], size[1])
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Frame()
			tt.Frame()
			if railUp(tt) {
				t.Fatalf("a phone stood the rail beside the crew: %q", tt.Texts())
			}
			if got := s.todoRailW(float64(w)); got != 0 {
				t.Fatalf("the tab took %v from the crew", got)
			}
			tab := railButton(t, tt, railStripLabel)
			if tab.W < pinTapMin || tab.H < pinTapMin || tab.X+tab.W < w-0.5 {
				t.Fatalf("the tab %v is not a thumb's target on the right edge", tab)
			}
			railQAShot(t, tt, fmt.Sprintf("phone-%d-tab.png", size[0]))

			clickCentre(tt, tab)
			pump("the sheet's page", func() bool { tt.Frame(); return s.cast != nil })
			tt.Frame()
			railQAShot(t, tt, fmt.Sprintf("phone-%d-sheet.png", size[0]))
			if !railUp(tt) {
				t.Fatalf("a tap on the tab did not open the rail: %q", tt.Texts())
			}
			page := railTarget(t, tt, "Release notes's page")
			if page.X+page.W < w-1 || page.X > railPhoneControl+2*railControlInset+3 || page.W < w/2 {
				t.Fatalf("the sheet's page %v does not take the phone's width %v", page, w)
			}
			for _, name := range []string{"Unpin Release notes", "Open Release notes in full", "Back to the crew"} {
				if r := railButton(t, tt, name); r.W < pinTapMin || r.H < pinTapMin {
					t.Errorf("%q is %v, under a thumb's target", name, r)
				}
			}

			clickCentre(tt, railButton(t, tt, "Back to the crew"))
			if railUp(tt) {
				t.Fatalf("× left the sheet open: %q", tt.Texts())
			}
			clickCentre(tt, railButton(t, tt, railStripLabel))
			if !railUp(tt) {
				t.Fatal("the tab did not open the sheet a second time")
			}
			tt.Key(0, ui.KeyEscape)
			tt.Frame()
			if railUp(tt) {
				t.Fatal("Escape left the sheet open")
			}
		})
	}
}

// A phone's grid pin is a thumb's target (44), under the thumb, never on it.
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
