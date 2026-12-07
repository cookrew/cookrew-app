package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"os"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
)

func pinCard(t *testing.T, s *Store, id string) {
	t.Helper()
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].ID == id {
			s.Workspace.Nodes[i].Pinned = true
			return
		}
	}
	t.Fatalf("no card %s", id)
}

// The Agents view gives its right to the workspace's pinned browser (the TODO
// board), and the crew keeps the rest; with nothing pinned it is as it was.
func TestPinnedCardTakesTheAgentsRail(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	const w, h = 1440, 900
	tt := ui.NewTester(s.View, w, h)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	if railUp(tt) {
		t.Fatalf("a rail with nothing pinned: %q", tt.Texts())
	}
	if !tt.HasText("Planner") {
		t.Fatalf("no crew: %q", tt.Texts())
	}
	if os.Getenv("TODO_RAIL_SHOTS") != "" {
		writePNG(t, "/tmp/todo-rail-shots/1-no-pin.png", tt.Image())
	}

	pinCard(t, s, "rr-browser")
	tt.Frame()
	tt.Frame()
	if !railUp(tt) {
		t.Fatalf("the pinned card has no rail: %q", tt.Texts())
	}
	rw := s.todoRailW(w)
	if rw < todoRailMin || rw > todoRailMax {
		t.Fatalf("rail width %v", rw)
	}
	pin, _ := tt.Find("Unpin Release notes")
	if float64(pin.X) < w-rw {
		t.Errorf("the rail's head at %v, left of the rail's edge %v", pin.X, w-rw)
	}
	// The crew stays, all of it left of the rail.
	for _, name := range []string{"Planner", "Reviewer", "Checker", "Notes"} {
		r, ok := tt.Find(name)
		if !ok {
			t.Fatalf("%s left the crew: %q", name, tt.Texts())
		}
		if float64(r.X+r.W) > w-rw {
			t.Errorf("%s at %v..%v runs under the rail from %v", name, r.X, r.X+r.W, w-rw)
		}
	}
	if os.Getenv("TODO_RAIL_SHOTS") != "" {
		writePNG(t, "/tmp/todo-rail-shots/2-pinned.png", tt.Image())
	}

	// A window too narrow for both shows the crew alone, the pinned page a tab on its edge (rail_fold.go).
	tt.SetSize(1000, 760)
	tt.Frame()
	if railUp(tt) {
		t.Errorf("a rail that leaves the crew a phone's width: %q", tt.Texts())
	}
	railButton(t, tt, railStripLabel)
}

func TestPinnedNoteActionsReceiveCoordinateClicks(t *testing.T) {
	for _, tc := range []struct {
		action  string
		receipt string
	}{
		{action: "Files", receipt: "Home"},
		{action: "OPEN HERE", receipt: "Heading İ"},
	} {
		t.Run(tc.action, func(t *testing.T) {
			s, _, tt, settle := runTeams(t)
			tt.SetSize(1440, 900)
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			pinCard(t, s, "rr-note")
			s.goStop(StopAgents)
			settle()

			r := railTarget(t, tt, tc.action)
			if button, ok := tt.AccessByRole(ui.RoleButton, tc.action); !ok || !button.Focusable {
				t.Errorf("%q is not a focusable button", tc.action)
			}
			// Click within the right edge of the action using the real hit test.
			x, y := r.X+r.W-2, r.Y+r.H/2
			tt.ClickAt(x, y)
			settle()
			if !tt.HasText(tc.receipt) {
				t.Fatalf("click %q at (%.1f, %.1f) did not show %q", tc.action, x, y, tc.receipt)
			}
		})
	}
}

func TestPinnedRailControlsReceiveCoordinateClicks(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-note")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()

	expand := railTarget(t, tt, "Open release-checklist in full")
	tt.ClickAt(expand.X+expand.W/2, expand.Y+expand.H/2)
	if s.item != "rr-note" || s.stop != StopArtifacts {
		t.Fatalf("expand opened item %q at stop %v", s.item, s.stop)
	}
	s.openItem("")
	s.goStop(StopAgents)
	tt.Frame()
	tt.Frame()

	unpin := railTarget(t, tt, "Unpin release-checklist")
	tt.ClickAt(unpin.X+unpin.W/2, unpin.Y+unpin.H/2)
	if s.itemCard("rr-note").Pinned || railUp(tt) {
		t.Fatal("unpin left the note pinned in the rail")
	}
	pump("the unpin update", func() bool {
		pinned, ok := lastPinPatch(src.accountSource, "rr-note")
		return ok && !pinned
	})
}

func TestPinnedRailControlsAcceptKeyboardInShortSection(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-note")
	const width, height = 520, 45
	tt := ui.NewTester(func(c *ui.Context) {
		s.todoRail(c, InkOf("ink", false), 0, width, height)
	}, width, height)
	tt.Frame()

	const expand, unpin = "Open release-checklist in full", "Unpin release-checklist"
	for _, action := range []string{expand, unpin} {
		button, ok := tt.AccessByRole(ui.RoleButton, action)
		if !ok || !button.Focusable || button.Bounds.H < 24 {
			t.Fatalf("%q lacks a full-sized focusable button: %+v", action, button)
		}
		tt.Key(0, ui.KeyTab)
		if !tt.Focused(action) {
			t.Fatalf("Tab did not focus %q", action)
		}
	}
	tt.Key(ui.Shift, ui.KeyTab)
	tt.Key(0, ui.KeyEnter)
	if s.item != "rr-note" {
		t.Fatalf("Enter opened %q", s.item)
	}
	tt.Key(0, ui.KeyTab)
	tt.Key(0, ui.KeySpace)
	if s.itemCard("rr-note").Pinned {
		t.Fatal("Space did not unpin the note")
	}
}

func TestPinnedBrowserUpperRightReceivesCoordinateClicks(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	// Keep the stage close to the fixture frame's aspect ratio, so the clicks
	// land on the picture itself even when the frame is letterboxed (the
	// rail's foot row takes railFootH under the page).
	tt := ui.NewTester(s.View, 1440, 480)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	pump("the live pinned browser", func() bool { return s.cast != nil && s.cast.canDrive() })
	tt.Frame()

	page := railTarget(t, tt, "Release notes's page")
	// Click inside the upper-right page where each floating button used to sit.
	for _, fromRight := range []float32{38, 17} {
		tt.ClickAt(page.X+page.W-fromRight, page.Y+17)
	}
	src.accountSource.mu.Lock()
	defer src.accountSource.mu.Unlock()
	var got []string
	for _, event := range src.sentCast {
		kind, _ := event["t"].(string)
		if kind != "down" && kind != "up" {
			continue
		}
		got = append(got, kind)
		x, y := event["x"].(float64), event["y"].(float64)
		if x <= 700 || x >= 800 || y <= 0 || y >= 40 || event["revision"] != 3 || event["frameSeq"] != 1 {
			t.Errorf("misrouted upper-right click: %v", event)
		}
	}
	if want := []string{"down", "up", "down", "up"}; !slices.Equal(got, want) {
		t.Fatalf("upper-right page got %v, want two complete clicks", got)
	}
}

func railTarget(t *testing.T, tt *ui.Tester, label string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q in the rail: %q", label, tt.Texts())
	}
	return r
}

// Leaving the Agents view ends the rail's stream: nothing else shows it.
// The rail's page is kept warm (owner via 版本经理, 2026-12-06): leaving the
// Agents view no longer ends its stream; an unpin does.
func TestLeavingTheAgentsViewKeepsTheRailStreamWarm(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	if s.cast == nil || s.cast.id != "rr-browser" {
		t.Fatalf("the rail opened no stream: %+v", s.cast)
	}
	warm := s.cast
	s.goStop(StopWorkspaces)
	if s.cast != warm {
		t.Errorf("the rail's stream was let go with the view: %+v", s.cast)
	}
	s.setPinned("rr-browser", false)
	if s.cast != nil {
		t.Errorf("an unpinned page kept its stream: %+v", s.cast)
	}
}

// What is pinned is listed in one place, in the canvas's order, and laid out in
// another: every pinned card has its cell, side by side in two columns.
func TestPinnedCardsAndTheirCells(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	if got := s.pinnedCards(); len(got) != 0 {
		t.Fatalf("pinned with nothing pinned: %v", got)
	}
	pinCard(t, s, "rr-screen")
	pinCard(t, s, "rr-browser")
	got := s.pinnedCards()
	if len(got) != 2 || got[0].ID != "rr-browser" || got[1].ID != "rr-screen" {
		t.Fatalf("pinned %v", got)
	}
	cells := railGrid(got, 2, 500, 800)
	if len(cells) != 2 || cells[1].card.ID != "rr-screen" || cells[1].x != 250 || cells[1].y != 0 || cells[1].h != 800 {
		t.Fatalf("cells %+v", cells)
	}
	if railGrid(nil, 2, 500, 800) != nil {
		t.Fatal("cells with nothing pinned")
	}
}

// railUp: the rail's head stands (its unpin), whatever is pinned.
func railUp(tt *ui.Tester) bool {
	for _, s := range tt.Texts() {
		if len(s) > 6 && s[:6] == "Unpin " {
			return true
		}
	}
	return false
}

// Switching stops must not make the pinned artifact jump, vanish and come
// back: the crew always lays out beside the rail, so a rail drawn only once
// the walk ended left an empty column (owner's recording, 2026-12-06). The
// walk from Workspaces to Agents is a real motion (Artifacts to Agents is a
// cut, where this cannot be seen).
func TestTheRailStandsThroughTheWalkToAgents(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	s.goStop(StopWorkspaces)
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: false})
	tt.Frame()
	tt.Frame()
	s.goStop(StopAgents)
	// Mid-walk, made deterministic: the motion is frozen part-way between the
	// two stops, so this frame is one of the walk's whatever the machine's speed.
	s.m15Aim()
	if s.m15.m == nil {
		t.Fatal("no motion to sample")
	}
	s.m15.m.V = s.m15.m.Target().V - 0.5
	s.m15.freeze = true
	tt.Frame()
	if !s.m15Moving() {
		t.Fatal("the walk is not in flight: this test would not see the bug")
	}
	if !railUp(tt) {
		t.Fatalf("the rail is missing mid-walk: %q", tt.Texts())
	}
}

// Leaving the Agents view must not throw the pinned page away: coming back
// shows the page it was on, with no reload (owner via 版本经理, 2026-12-06).
func TestThePinnedRailPageStaysWarm(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	s.goStop(StopAgents)
	tt := ui.NewTester(s.View, 1440, 900)
	tt.Frame()
	tt.Frame()
	pump("the rail's page", func() bool { return s.cast != nil })
	warm := s.cast
	s.goStop(StopWorkspaces)
	tt.Frame()
	tt.Frame()
	if s.cast != warm {
		t.Fatal("leaving the Agents view closed the pinned page")
	}
	s.goStop(StopAgents)
	tt.Frame()
	tt.Frame()
	if s.cast != warm {
		t.Fatal("coming back reopened the pinned page instead of keeping it")
	}
	// Unpinning is what ends it.
	s.setPinned("rr-browser", false)
	pump("the unpin", func() bool { return s.cast == nil })
	if s.cast != nil {
		t.Fatal("an unpinned page kept its stream")
	}
}

// WorkspaceChanged runs on every workspace event; closing every cast it sees
// put an open full view of an unpinned browser into a reload loop (版本经理,
// 2026-12-06). Only the rail's own stream is the rail's to let go.
func TestAnUnpinnedFullViewSurvivesAWorkspaceChange(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	s.openItem("rr-browser")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.Frame()
	tt.Frame()
	pump("the full view's page", func() bool { return s.cast != nil })
	open := s.cast
	raw, err := json.Marshal(s.Workspace)
	if err != nil {
		t.Fatal(err)
	}
	if !s.applyWorkspace(raw) {
		t.Fatal("the workspace did not apply")
	}
	if s.cast != open {
		t.Fatal("a workspace change closed a full view's stream (the reload loop)")
	}
	// And the rail still lets its own page go when its card is unpinned.
	pinCard(t, s, "rr-browser")
	s.closeCast()
	s.goStop(StopAgents)
	tt.Frame()
	tt.Frame()
	pump("the rail's page", func() bool { return s.cast != nil })
	if s.railCast != s.cast {
		t.Fatalf("the rail did not claim its stream: %+v", s.railCast)
	}
	s.setPinned("rr-browser", false)
	if s.cast != nil {
		t.Fatalf("an unpinned rail page kept its stream: %+v", s.cast)
	}
}

// QA m2 (12-06): on a phone the sheet's two controls sit in its head beside ×,
// not as a full-height column over the page.
func TestThePhoneSheetPutsItsControlsInTheHead(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	clickCentre(tt, railButton(t, tt, railStripLabel))
	pump("the sheet's page", func() bool { tt.Frame(); return s.cast != nil })
	tt.Frame()
	head := railButton(t, tt, "Back to the crew")
	for _, name := range []string{"Unpin Release notes", "Open Release notes in full"} {
		r := railButton(t, tt, name)
		if r.Y < head.Y-1 || r.Y > head.Y+head.H {
			t.Errorf("%q is at y %v, not in the sheet's head row (× at %v)", name, r.Y, head.Y)
		}
	}
	// The page takes the whole sheet: no 52 px control column on its left.
	page := railTarget(t, tt, "Release notes's page")
	if page.X > 3 {
		t.Errorf("the page starts at %v: a column still takes its left", page.X)
	}
}

// QA F3 (12-06): tapping a thumb to make it live must not blank the rail; the
// last picture stays until the new line paints.
func TestSwitchingTheLiveCardKeepsItsPicture(t *testing.T) {
	s, _, pump, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-browser")
	pinCard(t, s, "rr-screen")
	s.deep.arts.railFront = "rr-browser"
	s.goStop(StopAgents)
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	pump("the first page", func() bool { return s.cast != nil && s.cast.id == "rr-browser" })
	var buf bytes.Buffer
	png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 40, 30)))
	pic, err := ui.DecodeImage(buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	s.cast.frame = pic
	s.deep.arts.railFront = "rr-screen"
	tt.Frame()
	tt.Frame()
	if s.cast == nil || s.cast.id != "rr-screen" {
		t.Fatalf("the tapped thumb did not go live: %+v", s.cast)
	}
	if s.cast.still != pic {
		t.Fatal("the switch blanked the rail instead of keeping the last picture")
	}
}
