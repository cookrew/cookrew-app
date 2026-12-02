package app

import "testing"

// The dock keeps its identity when the stage switches from the devices page
// to the two-layer artifacts page between the press and release.
func TestP5PressSurvivesAStageChange(t *testing.T) {
	r, cancel := runDesk(t, newDeskSource(t, true))
	defer cancel()
	r.poll("the workspace", func() bool { return r.s.Workspace != nil })
	aCrew(r.s)
	land := func(stop Stop) {
		r.s.goStop(stop)
		r.s.m15Aim()
		r.s.m15.m.V = r.s.m15.m.Target().V
		r.tt.Frame()
	}
	land(StopDevices)
	heldAcross(t, r.tt, "workspaces", func() { land(StopArtifacts) })
	if r.s.stop != StopWorkspaces {
		t.Fatalf("the dock lost the press while the stage changed: stop %v", r.s.stop)
	}
}
