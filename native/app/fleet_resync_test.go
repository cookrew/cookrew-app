package app

import (
	"encoding/json"
	"testing"
)

// resyncFake counts the times the store asked its feed to start over.
type resyncFake struct {
	*m17Fake
	asked int
}

func (r *resyncFake) ResyncFleet() { r.asked++ }

func fleetEvent(t *testing.T, e map[string]any) FleetEvent {
	t.Helper()
	b, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	var event FleetEvent
	if err := json.Unmarshal(b, &event); err != nil {
		t.Fatal(err)
	}
	return event
}

// A missed delta (owner 12-07: "所有agent状态都没同步"): the feed is asked to start
// over, what was drawn stays until its snapshot, and the deltas meanwhile wait.
// It blanked the machine and asked for nothing, so a page sat on it until reloaded.
func TestFleetGapAsksForASnapshotAndKeepsTheView(t *testing.T) {
	src := &resyncFake{m17Fake: newM17Fake(t)}
	s := &Store{src: src}
	agent := func(phase string) map[string]any { return map[string]any{"id": "a1", "name": "Ada", "phase": phase} }
	snap := func(rev int, phase string) FleetEvent {
		return fleetEvent(t, map[string]any{"type": "snapshot", "snapshot": map[string]any{"v": 1, "rev": rev, "workspaces": []any{
			map[string]any{"id": "w1", "name": "W", "agents": []any{agent(phase)}},
		}}})
	}
	delta := func(rev int, phase string) FleetEvent {
		return fleetEvent(t, map[string]any{"type": "agent", "rev": rev, "workspaceId": "w1", "agent": agent(phase)})
	}
	phase := func() string {
		m := s.localMachine()
		if m == nil || m.Snapshot == nil || len(m.Snapshot.Workspaces) == 0 || len(m.Snapshot.Workspaces[0].Agents) == 0 {
			return "<none>"
		}
		return m.Snapshot.Workspaces[0].Agents[0].Phase
	}
	s.applyFleet(snap(1, "thinking"))
	s.applyFleet(delta(2, "replied"))
	if phase() != "replied" || src.asked != 0 {
		t.Fatalf("in order: %s, asked %d", phase(), src.asked)
	}
	s.applyFleet(delta(4, "idle")) // rev 3 never came
	if src.asked != 1 {
		t.Fatalf("a gap asked the feed to start over %d times", src.asked)
	}
	if phase() != "replied" {
		t.Fatalf("a gap blanked or changed the view: %s", phase())
	}
	s.applyFleet(delta(5, "waiting"))
	if phase() != "replied" || src.asked != 1 {
		t.Fatalf("a delta after the gap folded in: %s, asked %d", phase(), src.asked)
	}
	s.applyFleet(snap(9, "idle"))
	s.applyFleet(delta(10, "thinking"))
	if phase() != "thinking" {
		t.Fatalf("the snapshot did not end the gap: %s", phase())
	}
}

func TestFleetResumeUsesTheAppliedMarkAndTag(t *testing.T) {
	src := &resyncFake{m17Fake: newM17Fake(t)}
	s := &Store{src: src}
	s.applyFleet(fleetEvent(t, map[string]any{"type": "snapshot", "mark": "r.1", "tag": "T1", "snapshot": map[string]any{"v": 1, "rev": 1, "workspaces": []any{}}}))
	s.applyFleet(fleetEvent(t, map[string]any{"type": "resume", "have": "T1", "mark": "r.2", "tag": "T1", "rev": 2, "at": 123.0}))
	if src.asked != 0 || s.localMachine().Snapshot.Rev != 2 || s.fleetMark != "r.2" || s.fleetTag != "T1" {
		t.Fatalf("resume: asked %d rev %d mark %q tag %q", src.asked, s.localMachine().Snapshot.Rev, s.fleetMark, s.fleetTag)
	}
	s.applyFleet(fleetEvent(t, map[string]any{"type": "resume", "have": "other", "mark": "r.3", "tag": "T2", "rev": 3, "at": 124.0}))
	if src.asked != 1 || s.fleetMark != "" || s.fleetTag != "" {
		t.Fatalf("mismatch: asked %d mark %q tag %q", src.asked, s.fleetMark, s.fleetTag)
	}
}
