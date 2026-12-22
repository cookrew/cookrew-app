package app

import "testing"

// Owner 12-22: the phone's Active card said 2/3 (three agents, each "shell running · 1") while the
// capsule said 1 — an unread reply in another workspace, with nothing in the list for the three.
// The capsule now tells its count's source and lists the agents still on the job.
func TestCapsuleTellsElsewhereAndWatching(t *testing.T) {
	shells := []FleetAgent{{ID: "a", Name: "Artifact MCP", Phase: "idle"}, {ID: "b", Name: "Sign-in", Phase: "idle"}, {ID: "c", Name: "Updater", Phase: "idle"}}
	away := FleetAgent{ID: "z", Name: "Elsewhere", Phase: "replied"}
	s := &Store{open: "here"}
	s.Machines = []Machine{{Local: true, Snapshot: &FleetSnapshot{Workspaces: []FleetWorkspace{
		{ID: "here", Name: "Cookrew Dev", Agents: shells},
		{ID: "there", Name: "Other", Agents: []FleetAgent{away}},
	}}}}
	s.deep.watch.mons = map[string][]MonitorInfo{"a": {{Kind: "shell"}}, "b": {{Kind: "shell"}}, "c": {{Kind: "shell"}}}

	d := s.dockPending()
	if len(d.faces) != 1 || d.elsewhere != 1 || d.waiting != 0 {
		t.Fatalf("the coin's count: faces %d, elsewhere %d, waiting %d", len(d.faces), d.elsewhere, d.waiting)
	}
	if len(d.watching) != 3 {
		t.Fatalf("the shells at work are not listed: %+v", d.watching)
	}
	if got := dockAgentWords(d); got != "0 need you · 1 replied · 1 elsewhere · 3 watching" {
		t.Fatalf("list head: %q", got)
	}
	if got := dockAgentsLabel(d); got != "Agents, 1 want you, 1 elsewhere, 3 watching" {
		t.Fatalf("icon label: %q", got)
	}
	if s.agentsElsewhere() != 1 {
		t.Fatal("the Active card does not see the reply elsewhere")
	}
	for _, a := range d.watching {
		if s.p6FaceWants(a) {
			t.Fatalf("%s is at work, yet counted as wanting the owner", a.Name)
		}
	}
}
