package app

import "testing"

// Owner 12-28: a desk listed its agents twice, on the Bench and behind the capsule's agents icon.
// Beside the Bench the icon stands only for what the Bench does not say; a phone, which has no
// Bench on its chat page, keeps it.
func TestAgentsIconBesideTheBench(t *testing.T) {
	for _, tc := range []struct {
		name  string
		w     int
		here  bool // one of the open workspace wants the person
		other []p6Face
		want  bool
	}{
		{"desk, nobody", 1280, false, nil, false},
		{"desk, one on the Bench", 1280, true, nil, false},
		{"desk, one of another workspace", 1280, true, []p6Face{{a: FleetAgent{ID: "away"}, isAway: true}}, true},
		{"desk, one of the front workspace while another is open", 1280, false, []p6Face{{a: FleetAgent{ID: "front"}}}, true},
		{"desk, one of another machine", 1280, false, []p6Face{{remote: &m17RemoteAgent{}}}, true},
		{"phone, nobody", 390, false, nil, true},
		{"phone, one", 390, true, nil, true},
	} {
		s, _, _ := chatFullWorld(t, tc.w)
		faces := tc.other
		if a, _ := chatTwoAgents(t, s); tc.here {
			faces = append([]p6Face{{a: a}}, faces...)
		}
		if got := s.agentsHalfOn(dockPendingData{faces: faces}); got != tc.want {
			t.Errorf("%s: the agents icon stands %v, want %v", tc.name, got, tc.want)
		}
	}
}

// With the artifacts alone, the box starts right after them; an agent in full brings the agents
// half back, wearing the face the words go to.
func TestBoxTakesTheAgentsIconsRoom(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	// This machine alone, with the open workspace alone.
	open, local := *s.openWorkspace(), *s.localMachine()
	snap := *local.Snapshot
	snap.Workspaces = []FleetWorkspace{open}
	local.Snapshot = &snap
	s.Machines = []Machine{local}
	settle()
	if findPrefix(tt, "Agents, ") || !findPrefix(tt, "Artifacts, ") {
		t.Fatalf("beside the Bench the capsule is not the artifacts alone: %q", tt.Texts())
	}
	if s.gulp.host.W != pillLoneW {
		t.Errorf("the artifacts alone are %v wide, want %v", s.gulp.host.W, float32(pillLoneW))
	}
	shelfShot(tt, "desk-artifacts-alone.png")
	a, _ := chatTwoAgents(t, s)
	s.openFull(a.ID)
	settle()
	if !findPrefix(tt, "Agents, ") || s.gulp.host.W != pillW {
		t.Errorf("the box does not wear %s in full (pill %v wide)", a.Name, s.gulp.host.W)
	}
}
