package app

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The troops on the demo cast (testdata/fleet.json), mounted over the window
// as the renderer would mount them off the stage: the crew down the right in
// the agents group's form, the browsers and notes down the left.
func petHarness(t *testing.T, extra int) (*Store, *ui.Tester, memPrefs) {
	t.Helper()
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	// The troop opens full views: the chat body needs a context and a source to read
	// (a nil one crashed the frame once full views could stand over an open artifact).
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, ctx: ctx,
		src: p2DeskSource{accountSource: &accountSource{fx: fx}}, update: func(func()) {}}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	for i := 0; i < extra; i++ {
		canvas.Nodes = append(canvas.Nodes, Card{ID: fmt.Sprintf("extra-%d", i), Kind: "note", Name: fmt.Sprintf("note %d", i), Content: "# Heading\nline"})
	}
	s.Workspace = &canvas
	prefs := memPrefs{}
	s.pets.prefs = prefs
	view := func(c *ui.Context) {
		s.View(c)
		w, h := c.Size()
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).PassThrough().Children(func() {
			s.agentPetsView(c, InkOf(s.Skin, false), w, h, HeaderH, h-72, 1_700_000_000_000)
			s.itemPetsView(c, InkOf(s.Skin, false), w, h, HeaderH, h-72, "", nil)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.Frame()
	tt.Frame()
	return s, tt, prefs
}

func center(t *testing.T, tt *ui.Tester, label string) (float32, float32) {
	t.Helper()
	r, ok := tt.Find(label)
	if !ok {
		t.Fatalf("no %q: %q", label, tt.Texts())
	}
	return r.X + r.W/2, r.Y + r.H/2
}

func TestPetTroopFlow(t *testing.T) {
	s, tt, prefs := petHarness(t, 0)
	click := func(label string) {
		t.Helper()
		x, y := center(t, tt, label)
		tt.ClickAt(x, y)
		tt.Frame()
		tt.Frame()
	}
	// The crew: Planner needs you, Reviewer works, Checker has a reply, Notes rests; the seal says four.
	for _, l := range []string{"Planner, needs you", "Reviewer, working", "agents", "artifacts", "Tuck the agents away", "Note: release-checklist", "Browser: Release notes"} {
		center(t, tt, l)
	}
	if !tt.HasText("4") {
		t.Fatalf("the seal: %q", tt.Texts())
	}

	// Rest the pointer on a face: its name slides out.
	x, y := center(t, tt, "Browser: Release notes")
	tt.Move(x, y)
	tt.Frame()
	tt.Frame()
	if s.pets.items.hover != "rr-browser" || !tt.HasText("Release notes") {
		t.Fatalf("name tag: hover %q, %q", s.pets.items.hover, tt.Texts())
	}

	// Once: its card beside it. Who uses it, the address, OPEN.
	click("Browser: Release notes")
	if s.pets.items.open != "rr-browser" {
		t.Fatal("the card did not open")
	}
	for _, w := range []string{"BROWSER", "used by 1", "used by", "Checker", "OPEN"} {
		if !tt.HasText(w) {
			t.Fatalf("item card lacks %q: %q", w, tt.Texts())
		}
	}
	// Escape closes it.
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if s.pets.items.open != "" {
		t.Fatal("Escape left the card open")
	}
	// Twice: in full.
	click("Browser: Release notes")
	click("Browser: Release notes")
	if s.item != "rr-browser" || s.pets.items.open != "" {
		t.Fatalf("second click: item %q, open %q", s.item, s.pets.items.open)
	}
	s.openItem("")

	// An agent: its card (AgentCard), then its face is its full view, the card closed.
	click("Reviewer, working")
	if s.pets.agents.open != "rr-reviewer" || !tt.HasText("Reviewer") {
		t.Fatalf("agent card: %q", tt.Texts())
	}
	// A press outside closes it.
	tt.ClickAt(590, 400)
	tt.Frame()
	if s.pets.agents.open != "" {
		t.Fatal("a press outside left the card open")
	}
	click("Reviewer, working")
	click("Open Reviewer in full")
	if s.full != "rr-reviewer" || s.pets.agents.open != "" {
		t.Fatalf("open: full %q, card %q", s.full, s.pets.agents.open)
	}
	s.openFull("")

	// The grip tucks the troop into one coin with the count; a press on it brings it back.
	click("Tuck the artifacts away")
	if !s.pets.items.tucked || prefs["cookrew.pets.items.tucked"] != "1" || !tt.HasText("4") {
		t.Fatalf("tucked: %v %q %q", s.pets.items.tucked, prefs, tt.Texts())
	}
	click("Show the artifacts")
	if s.pets.items.tucked {
		t.Fatal("the grip did not bring it back")
	}

	// A drag on the grip moves the troop and remembers it; the press that ends it is no click.
	gx, gy := center(t, tt, "Tuck the artifacts away")
	tt.Press(gx, gy)
	tt.Frame()
	for i := 1; i <= 6; i++ {
		tt.Move(gx+float32(i*10), gy-float32(i*12))
		tt.Frame()
	}
	tt.Release(gx+60, gy-72)
	tt.Frame()
	tt.Frame()
	if s.pets.items.saved == nil || prefs["cookrew.pets.items.spot"] == "" || s.pets.items.tucked {
		t.Fatalf("drag: saved %v, prefs %q, tucked %v", s.pets.items.saved, prefs, s.pets.items.tucked)
	}
	if sp, _ := readSpot(prefs["cookrew.pets.items.spot"]); sp.X < 50 || sp.Bottom < 60 {
		t.Fatalf("the spot did not follow the drag: %+v", sp)
	}
}

// More browsers and notes than a troop shows: "+N", then all of them, then "–".
func TestPetTroopMore(t *testing.T) {
	s, tt, _ := petHarness(t, 8)
	more := len(s.Workspace.Nodes) - 4 - petMaxDesk
	label := fmt.Sprintf("%d more", more)
	x, y := center(t, tt, label)
	if !tt.HasText(fmt.Sprintf("+%d", more)) {
		t.Fatalf("no +%d: %q", more, tt.Texts())
	}
	tt.ClickAt(x, y)
	tt.Frame()
	if !s.pets.items.expanded || !tt.HasText("–") {
		t.Fatalf("expanded: %v %q", s.pets.items.expanded, tt.Texts())
	}
	writePNG(t, "../parity/out/pets.png", tt.Image())
}
