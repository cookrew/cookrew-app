package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// ConsoleMachine's zoom sync on the walked console: an address inside a machine
// puts the view on its level; the view writes its address as it moves, without
// entering the machine again; its devices stop is the way out.
func TestConsoleZoomSync(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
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

	// Its devices stop is the way out: the account's machines.
	st.goStop(StopDevices)
	p.until(t, "back on Devices", func() bool {
		v, _ := p.app.C.Runtime.State()
		return v.Kind == "devices" && p.app.machine == nil && p.app.C.Router.Get().Kind == "devices"
	})

	// Back in at an agent: its card on the crew.
	st = enter(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Agent: "a7", Side: "agents"})
	if st.stop != StopAgents || st.card != "a7" || st.focus != "a7" {
		t.Fatalf("entered at stop %v, card %q", st.stop, st.card)
	}
}

// ConsoleMachine · consoleLanding on the walked console: a notification pressed
// while Studio is drawn goes to its workspace (switched to) and that agent or
// artifact in full, at once; pressed from the Devices level, Studio is entered
// at the address and lands there on its way in.
func TestConsoleLanding(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
	inside := func() bool {
		v, _ := p.app.C.Runtime.State()
		return v.Kind == "machine" && p.app.machine != nil
	}

	// From the Devices level: entered at the address, an agent in full.
	p.app.land(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w1", Agent: "a7", Side: "agents", Full: true})
	p.until(t, "the machine", inside)
	st := p.app.machine
	if st.full != "a7" || st.stop != StopAgents {
		t.Fatalf("landed at full %q, stop %v", st.full, st.stop)
	}

	// Inside it: another workspace's artifact in full, now, and the workspace switched behind it.
	p.app.land(console.Route{Kind: "machine", Machine: d.Studio, Workspace: "w2", Side: "items", Item: "n1"})
	if st.item != "n1" || st.stop != StopArtifacts || st.open != "w2" || st.full != "" {
		t.Fatalf("landed at item %q, stop %v, open %q, full %q", st.item, st.stop, st.open, st.full)
	}
	if p.app.machine != st {
		t.Fatal("a landing in the machine drawn entered it again")
	}
	p.until(t, "the switch asked", func() bool { return st.List.ActiveID == "w2" || st.Err != "" || !st.pending })
}
