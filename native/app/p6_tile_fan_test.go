package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The workspace tile's hands, driven through the window's own presses (WorkspaceTile.tsx;
// owner 2026-12-02: "workspace 卡上的 artifacts 点不动" — the whole folder was one door
// straight to the artifacts stop: the fan never opened, never paged, no sheet opened).

type p6TileRun struct {
	t      *testing.T
	s      *Store
	v      *ui.Tester
	settle func()
	ws     *FleetWorkspace
}

func p6TileStart(t *testing.T) *p6TileRun {
	t.Helper()
	s, settle := p6Store(t, StopWorkspaces)
	v := ui.NewTester(s.View, 1180, 760)
	r := &p6TileRun{t: t, s: s, v: v, settle: settle}
	r.frame()
	m := s.localMachine()
	for i := range m.Snapshot.Workspaces {
		if len(s.p6TileDeck(&m.Snapshot.Workspaces[i])) > 1 {
			r.ws = &m.Snapshot.Workspaces[i]
			break
		}
	}
	if r.ws == nil {
		t.Fatal("no workspace in the fixture holds two artifacts")
	}
	return r
}

func (r *p6TileRun) frame() {
	r.v.Frame()
	r.settle()
	r.v.Frame()
}

func (r *p6TileRun) rect(label string) ui.Rect {
	r.t.Helper()
	b, ok := r.v.Find(label)
	if !ok {
		r.t.Fatalf("no %q on screen: %q", label, r.v.Texts())
	}
	return b
}

func (r *p6TileRun) clickIn(label string) {
	r.t.Helper()
	b := r.rect(label)
	r.v.ClickAt(b.X+b.W/2, b.Y+b.H/2)
	r.frame()
}

func (r *p6TileRun) tile() *p6Tile { return r.s.p6TileOf(r.ws.ID) }

func (r *p6TileRun) still(what string) {
	r.t.Helper()
	if r.s.stop != StopWorkspaces || r.s.item != "" {
		r.t.Fatalf("%s: left the tiles (stop %v, item %q)", what, r.s.stop, r.s.item)
	}
}

// The fan's first press opens it over the tile; its second opens the sheet in front as its card.
func TestTileFanOpensThenOpensTheFrontSheet(t *testing.T) {
	r := p6TileStart(t)
	deck := r.s.p6TileDeck(r.ws)
	fan := r.ws.Name + " artifacts deck"
	shut := r.rect(fan)
	r.clickIn(fan)
	r.still("the first press")
	if !r.tile().open {
		t.Fatal("the first press on the deck did not open the fan")
	}
	if open := r.rect(fan); open.H <= shut.H*1.5 {
		t.Fatalf("the open fan did not rise over the tile: %v → %v", shut, open)
	}
	r.clickIn(fan)
	// Its card stands on the workspace's Agents page (owner 12-25): there is no artifacts stop to land on.
	if r.s.stop != StopAgents || r.s.item != deck[0].ID || r.s.open != r.ws.ID {
		t.Fatalf("the open fan's press: stop %v item %q open %q, want agents, %q, %q", r.s.stop, r.s.item, r.s.open, deck[0].ID, r.ws.ID)
	}
}

// The pocket is the artifacts' door: the Agents page's Shelf now (owner 12-15), on the
// sheet in front, not the sheet in full.
func TestTilePocketOpensTheArtifacts(t *testing.T) {
	r := p6TileStart(t)
	r.clickIn("Open " + r.ws.Name + " artifacts")
	if r.s.stop != StopAgents || r.s.open != r.ws.ID || r.s.item != "" {
		t.Fatalf("the pocket: stop %v open %q item %q", r.s.stop, r.s.open, r.s.item)
	}
}

// A sideways drag pages the deck (useSwipe): the next sheet comes to the front and the
// pocket says so (2/N); the drag is no click, and opened nothing.
func TestTileFanPagesByDrag(t *testing.T) {
	r := p6TileStart(t)
	deck := r.s.p6TileDeck(r.ws)
	fan := r.rect(r.ws.Name + " artifacts deck")
	x, y := fan.X+fan.W*0.7, fan.Y+fan.H/2
	r.v.Press(x, y)
	r.frame()
	for i := 1; i <= 12; i++ {
		r.v.Move(x-float32(i)*14, y)
		r.frame()
	}
	r.v.Release(x-168, y)
	r.frame()
	r.still("the drag")
	if r.tile().open {
		t.Fatal("the drag opened the fan: a drag is no click")
	}
	if got := r.tile().index; got != 1 {
		t.Fatalf("the drag left the deck at %d, want 1", got)
	}
	if want := "2/" + itoa(len(deck)); !r.v.HasText(want) {
		t.Fatalf("the pocket does not say %q: %q", want, r.v.Texts())
	}
	if !r.v.HasText(deck[1].Title) {
		t.Fatalf("the pocket does not name the sheet in front, %q", deck[1].Title)
	}
	// And the press that opens the fan now opens that one.
	r.clickIn(r.ws.Name + " artifacts deck")
	r.clickIn(r.ws.Name + " artifacts deck")
	if r.s.item != deck[1].ID {
		t.Fatalf("the open fan opened %q, want the front %q", r.s.item, deck[1].ID)
	}
}

// The owner's hit rules (workspace-card-demo · T3): a press that travelled more than
// 8 px, or was held 400 ms, is no click — on the name, the crew's row and the pocket;
// and the pointer resting on the deck opens nothing.
func TestTileSlopAndHoldAreNoClick(t *testing.T) {
	r := p6TileStart(t)
	for _, label := range []string{"Open " + r.ws.Name + " agents", "Open " + r.ws.Name + " artifacts"} {
		b := r.rect(label)
		x, y := b.X+b.W/2, b.Y+b.H/2
		// Drifted 10 px down (no deck drag: vertical).
		r.v.Press(x, y)
		r.frame()
		r.v.Move(x, y+5)
		r.v.Move(x, y+10)
		r.v.Release(x, y+10)
		r.frame()
		r.still(label + " drifted 10 px")
		// Held.
		r.v.Press(x, y)
		r.frame()
		r.v.Advance(450 * time.Millisecond)
		r.v.Release(x, y)
		r.frame()
		r.still(label + " held 450 ms")
	}
	// A short press still is a click.
	r.clickIn("Open " + r.ws.Name + " agents")
	if r.s.stop != StopAgents {
		t.Fatalf("a plain press on the name did not open the crew: stop %v", r.s.stop)
	}
	// Hovering the deck opens nothing.
	r2 := p6TileStart(t)
	fan := r2.rect(r2.ws.Name + " artifacts deck")
	r2.v.Move(fan.X+fan.W/2, fan.Y+fan.H/2)
	r2.frame()
	r2.v.Advance(time.Second)
	r2.frame()
	if r2.tile().open {
		t.Fatal("hovering the deck opened the fan")
	}
}

// A face's first tap brings its agent up in the tile; the second goes to the agent.
func TestTileFaceTwoTaps(t *testing.T) {
	r := p6TileStart(t)
	agents := ByStatus(r.ws.Agents)
	if len(agents) == 0 {
		t.Skip("no crew")
	}
	a := agents[0]
	r.clickIn(a.Name)
	r.still("the first tap")
	if tl := r.tile(); !tl.agentMode || tl.agent != a.ID {
		t.Fatalf("the first tap did not bring %s up: %+v", a.Name, tl)
	}
	if !r.v.HasText("Open " + a.Name + " in full") {
		r.rect("Open " + a.Name + " in full")
	}
	r.clickIn(a.Name)
	if r.s.stop != StopAgents || r.s.card != a.ID {
		t.Fatalf("the second tap: stop %v card %q, want the crew on %q", r.s.stop, r.s.card, a.ID)
	}
}
