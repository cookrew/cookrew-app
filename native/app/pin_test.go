package app

import (
	"errors"
	"math"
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

func railQAShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if os.Getenv("AGENT_RAIL_SHOTS") != "" {
		os.MkdirAll("/tmp/agent-rail-qa", 0o755)
		writePNG(t, "/tmp/agent-rail-qa/"+name, tt.Image())
	}
}

// PIN AN ARTIFACT INTO THE AGENTS VIEW (owner 2026-12-05): the float's head and the column's cell pin it, the
// rail's head unpins it, each as one node update {pinned}; a pinned cell wears the pin, and the rail goes with
// the last pinned card.
func TestPinFromTheFloatTheColumnAndTheRail(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	s.openFull("rr-checker")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	checker, _ := s.fullAgent()
	if checker == nil {
		t.Fatal("no checker in full")
	}
	arts := s.artsOf(checker)
	if len(arts) < 2 {
		t.Fatalf("the checker has %d artifacts; the test wants two", len(arts))
	}
	floated, other := arts[0], arts[1]

	// The float's head pins it: the card says so at once, and the Mac is told.
	if !s.floatArt("rr-checker", floated.ID) {
		t.Fatal("no float")
	}
	tt.Frame()
	railQAShot(t, tt, "float-head.png")
	if err := tt.Click("Pin " + floated.Title); err != nil {
		t.Fatalf("no pin on the float's head: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	if c := s.itemCard(floated.ID); c == nil || !c.Pinned {
		t.Fatal("the float's pin did not pin the card")
	}
	pump("the pin's update", func() bool { v, ok := lastPinPatch(src.accountSource, floated.ID); return ok && v })
	// Pinned, the float's head unpins.
	if _, ok := tt.Find("Unpin " + floated.Title); !ok {
		t.Errorf("the pinned float's head offers no unpin: %q", tt.Texts())
	}

	// The column's cell pins the other one, from its hover button, and then wears the pin.
	r, ok := tt.Find(other.Title)
	if !ok {
		t.Fatalf("no column cell for %s: %q", other.Title, tt.Texts())
	}
	tt.Move(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	if err := tt.Click("Pin " + other.Title); err != nil {
		t.Fatalf("no pin on the column cell: %v", err)
	}
	tt.Frame()
	pump("the column pin's update", func() bool { v, ok := lastPinPatch(src.accountSource, other.ID); return ok && v })
	tt.Move(10, 10)
	tt.Frame()
	if _, ok := tt.Find("Unpin " + other.Title); !ok {
		t.Errorf("the pinned cell wears no pin with the pointer away: %q", tt.Texts())
	}
	railQAShot(t, tt, "column-pinned.png")

	// The Agents view: both in its rail, each with its own unpin.
	s.full = ""
	s.goStop(StopAgents)
	tt.Frame()
	tt.Frame()
	if s.todoRailW(1440) == 0 {
		t.Fatal("no rail with two cards pinned")
	}
	railQAShot(t, tt, "rail.png")
	for _, a := range []thing{floated, other} {
		if err := tt.Click("Unpin " + a.Title); err != nil {
			t.Fatalf("no unpin for %s in the rail: %v (%q)", a.Title, err, tt.Texts())
		}
		tt.Frame()
		pump("the unpin's update", func() bool { v, ok := lastPinPatch(src.accountSource, a.ID); return ok && !v })
	}
	tt.Frame()
	if s.todoRailW(1440) != 0 || len(s.pinnedCards()) != 0 {
		t.Errorf("the rail stayed with nothing pinned: %v", s.pinnedCards())
	}
}

func TestArtifactsStopPinReceivesCoordinateClicks(t *testing.T) {
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	s.goStop(StopArtifacts)
	tt.Frame()
	tt.Frame()

	thumb := railTarget(t, tt, "note: release-checklist")
	pin := checkRenderedPin(t, tt, s, src, pump, "rr-note", "release-checklist")
	if thumb.W == 168 || math.Abs(float64(pin.W-thumb.W*22/168)) > 0.5 {
		t.Fatalf("pin %v does not follow the desk camera scale of thumb %v", pin, thumb)
	}
	if pin.Y < thumb.Y+thumb.H || pin.X < thumb.X || pin.X+pin.W > thumb.X+thumb.W+0.5 {
		t.Fatalf("pin %v should sit beside the caption under thumb %v", pin, thumb)
	}
	if s.item != "" {
		t.Fatalf("the pin opened %q before the thumb was clicked", s.item)
	}
	tt.ClickAt(thumb.X+thumb.W/2, thumb.Y+thumb.H/2)
	if s.item != "rr-note" {
		t.Fatalf("thumb opened %q", s.item)
	}
}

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

			remove := railTarget(t, tt, "Remove release-checklist")
			owner := railTarget(t, tt, "Used by Planner")
			pin := checkRenderedPin(t, tt, s, src, pump, "rr-note", "release-checklist")
			if owner.X+owner.W > pin.X || pin.X+pin.W > remove.X || pin.Y >= remove.Y+remove.H || pin.Y+pin.H <= remove.Y {
				t.Fatalf("owner %v, pin %v and remove %v should have separate targets in the same row", owner, pin, remove)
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

// A pinned note stands in the rail with its words.
func TestPinnedNoteShowsInTheRail(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	note := s.itemCard("rr-note")
	if note == nil {
		t.Fatal("no note in the fixture")
	}
	note.Content = "# Ship list\n- tag the release"
	pinCard(t, s, "rr-note")
	tt := ui.NewTester(s.View, 1440, 900)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	tt.Frame()
	tt.Frame()
	if !tt.HasText("tag the release") {
		t.Fatalf("the pinned note's words are not in the rail: %q", tt.Texts())
	}
	if !railUp(tt) {
		t.Errorf("the note's rail head has no unpin: %q", tt.Texts())
	}
}

// The rail's layout: every pinned card in a two-column grid of equal cells, in
// the canvas's order until the owner moves one; a narrow rail takes one column,
// and one card the whole rail.
func TestRailGridLaysOut(t *testing.T) {
	s, _, _, cancel := deepStore(t)
	defer cancel()
	pinCard(t, s, "rr-screen")
	pinCard(t, s, "rr-browser")
	pinCard(t, s, "rr-note")
	cards := s.railCards()
	if len(cards) != 3 {
		t.Fatalf("pinned %d of 3 (notes are pinned too): %v", len(cards), cards)
	}
	cols := railCols(len(cards), 560, deskRail.gutter())
	if cols != 2 {
		t.Fatalf("a 560 rail takes %d columns", cols)
	}
	cells := railGrid(cards, cols, 560, 900)
	want := []railCell{
		{x: 0, y: 0, w: 280, h: 450, col: 0, row: 0},
		{x: 280, y: 0, w: 280, h: 450, col: 1, row: 0},
		{x: 0, y: 450, w: 280, h: 450, col: 0, row: 1},
	}
	for i, c := range cells {
		w := want[i]
		if c.card != cards[i] || c.x != w.x || c.y != w.y || c.w != w.w || c.h != w.h || c.col != w.col || c.row != w.row {
			t.Errorf("cell %d is %+v, want %+v of %s", i, c, w, cards[i].ID)
		}
	}
	if got := railCols(3, 2*(deskRail.gutter()+railBodyMinW)-1, deskRail.gutter()); got != 1 {
		t.Errorf("a narrow rail takes %d columns", got)
	}
	if got := railCols(1, 900, deskRail.gutter()); got != 1 {
		t.Errorf("one card takes %d columns", got)
	}
	if one := railGrid(cards[:1], 1, 560, 900); len(one) != 1 || one[0].w != 560 || one[0].h != 900 {
		t.Errorf("one card: %+v", one)
	}
	// The front browser is the one tapped live, else the first in the rail's order.
	if got := railFrontID(cards, ""); got != "rr-browser" {
		t.Errorf("the first browser in order is %q", got)
	}
	if got := railFrontID(cards, "rr-screen"); got != "rr-screen" {
		t.Errorf("the tapped browser is not the front: %q", got)
	}
	if got := railFrontID(cards, "rr-note"); got != "rr-browser" {
		t.Errorf("a note took the cast: %q", got)
	}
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
		t.Fatal("the pin waited for the Mac: the rail should take it at once")
	}
	pump("the refusal", func() bool { c := s.itemCard("rr-browser"); return c != nil && !c.Pinned })
	if s.deep.arts.err == "" {
		t.Error("the refusal said nothing")
	}
}
