package app

import (
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// ConsoleMachine's zoom sync on the walked console: an address inside a machine
// puts the view on its level; the view writes its address as it moves, without
// entering the machine again; leaving it is the way out (no Devices level, owner
// 2026-12-19: the card under the bar, Open <machine>).
func TestConsoleZoomSync(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
	out := func() {
		t.Helper()
		p.app.C.Runtime.Leave()
		p.until(t, "the card", func() bool { return p.app.machine == nil && p.tt.HasText("Open Studio") })
	}
	// The walk went into Studio by itself; the addresses below are each entered from outside.
	out()
	enter := func(route console.Route) *Store {
		t.Helper()
		p.app.C.Router.Go(route)
		p.until(t, "the machine", func() bool {
			v, _ := p.app.C.Runtime.State()
			return v.Kind == "machine" && p.app.machine != nil
		})
		return p.app.machine
	}
	// The machine says which workspaces it holds (the fake Mac answers its fleet only).
	answered := func(st *Store) {
		st.Machines = []Machine{{ID: d.Studio, Local: true, Online: true, Snapshot: &FleetSnapshot{
			Workspaces: []FleetWorkspace{{ID: "w1", Name: "Cookrew", State: "focused"}, {ID: "w2", Name: "Docs Site", State: "background"}}}}}
	}

	// Into Studio at a workspace's artifacts: there, not at its workspaces.
	st := enter(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Side: "items"})
	if st.stop != StopArtifacts || st.open != "w1" {
		t.Fatalf("entered at stop %v, open %q", st.stop, st.open)
	}

	// Until the machine says where the view is, the address it was entered at stands.
	st.goStop(StopAgents)
	p.settle()
	if r := p.app.C.Router.Get(); r.Side != "items" || r.Workspace != "w1" {
		t.Fatalf("the address moved before the machine said: %+v", r)
	}
	// The view moves: the address follows, and the machine is not entered again.
	answeredAt := st
	answered(answeredAt)
	p.until(t, "the address at the crew", func() bool {
		r := p.app.C.Router.Get()
		return r.Kind == "machine" && r.Workspace == "w1" && r.Side == "agents" && r.Agent == ""
	})
	if p.app.machine != st {
		t.Fatal("a move inside the machine entered it again")
	}
	st.goStop(StopWorkspaces)
	p.until(t, "the address at the machine", func() bool {
		r := p.app.C.Router.Get()
		return r.Kind == "machine" && r.Machine == d.Studio && r.Workspace == ""
	})

	// Leaving is the way out: the card, the address off the machine.
	out()
	if r := p.app.C.Router.Get(); r.Kind == "machine" {
		t.Fatalf("the address stayed in the machine: %+v", r)
	}

	// Back in at an agent: its card on the crew.
	st = enter(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Agent: "a7", Side: "agents"})
	if st.stop != StopAgents || st.card != "a7" || st.focus != "a7" {
		t.Fatalf("entered at stop %v, card %q", st.stop, st.card)
	}
}

// ConsoleMachine · consoleLanding on the walked console: a notification pressed
// while Studio is drawn goes to its workspace (switched to) and that agent or
// artifact in full, at once; pressed from outside (the card, no Devices level
// since 2026-12-19), Studio is entered at the address and lands there on its way in.
func TestConsoleLanding(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
	inside := func() bool {
		v, _ := p.app.C.Runtime.State()
		return v.Kind == "machine" && p.app.machine != nil
	}
	p.app.C.Runtime.Leave()
	p.until(t, "the card", func() bool { return p.app.machine == nil && p.tt.HasText("Open Studio") })

	// From outside: entered at the address, an agent in full.
	p.app.land(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Agent: "a7", Side: "agents", Full: true})
	p.until(t, "the machine", inside)
	st := p.app.machine
	if st.full != "a7" || st.stop != StopAgents {
		t.Fatalf("landed at full %q, stop %v", st.full, st.stop)
	}

	// Inside it, an artifact of the workspace shown: its card, and the agent in full still by it.
	p.app.land(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Side: "items", Item: "n0"})
	if st.item != "n0" || st.full != "a7" || st.stop != StopAgents {
		t.Fatalf("landed at item %q beside full %q, stop %v", st.item, st.full, st.stop)
	}

	// Inside it: another workspace's artifact as its card, now, on that workspace's page, and the
	// workspace switched behind it. The agent in full was the workspace left behind's: it is closed.
	p.app.land(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w2", Side: "items", Item: "n1"})
	if st.item != "n1" || st.stop != StopAgents || st.open != "w2" || st.full != "" {
		t.Fatalf("landed at item %q, stop %v, open %q, full %q", st.item, st.stop, st.open, st.full)
	}
	if p.app.machine != st {
		t.Fatal("a landing in the machine drawn entered it again")
	}
	p.until(t, "the switch asked", func() bool { return st.List.ActiveID == "w2" || st.Err != "" || !st.pending })
}

// console-main.tsx · applyTheme(storedTheme()) with skin-sync.ts: the card outside a machine wears
// the kept skin; a machine entered says its own, and the page takes it and keeps it for the next load.
func TestConsoleWearsTheKeptSkin(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
	p.app.C.Runtime.Leave()
	p.until(t, "the card", func() bool { return p.app.machine == nil && p.tt.HasText("Open Studio") })
	paperAt := func() ui.Color {
		p.tt.Frame()
		r, g, b, _ := p.tt.Image().At(40, 620).RGBA() // bare page, left of the card
		return ui.RGB(uint8(r>>8), uint8(g>>8), uint8(b>>8))
	}
	near := func(a, b ui.Color) bool {
		return abs(int(a.R)-int(b.R)) < 24 && abs(int(a.G)-int(b.G)) < 24 && abs(int(a.B)-int(b.B)) < 24
	}
	if got := paperAt(); !near(got, InkOf("ink", false).Paper) {
		t.Fatalf("no kept skin: %v, not the ink's paper", got)
	}
	p.app.Skin = "riso"
	if got := paperAt(); !near(got, InkOf("riso", false).Paper) {
		t.Fatalf("kept riso: %v, not its paper %v", got, InkOf("riso", false).Paper)
	}
	p.app.Skin = "no-such-skin"
	if got := paperAt(); !near(got, InkOf("ink", false).Paper) {
		t.Fatalf("an unknown skin: %v, not the ink's paper", got)
	}

	var kept []string
	p.app.KeepSkin = func(id string) { kept = append(kept, id) }
	p.app.C.Router.Go(console.Route{Kind: "machine", Machine: d.Studio, Side: "agents"})
	p.until(t, "the machine", func() bool { v, _ := p.app.C.Runtime.State(); return v.Kind == "machine" && p.app.machine != nil })
	p.app.machine.Skin = "obsidian" // what the machine says it wears (/api/skin)
	p.tt.Frame()
	if p.app.Skin != "obsidian" || len(kept) != 1 || kept[0] != "obsidian" {
		t.Fatalf("the machine's skin was not taken: page %q, kept %q", p.app.Skin, kept)
	}
	p.tt.Frame()
	if len(kept) != 1 {
		t.Fatalf("kept again on the next frame: %q", kept)
	}
}
