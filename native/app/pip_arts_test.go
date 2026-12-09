package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-09: the artifact an agent is operating rises as a picture in the pinned rail's corner,
// newest in front; when the agent rests or waits, it flies to the bar's artifacts group.

func pipStore(t *testing.T) *Store {
	t.Helper()
	s := p3Store(t, StopAgents)
	s.Workspace.Nodes = append(s.Workspace.Nodes,
		Card{ID: "b1", Kind: "browser", Name: "Board", URL: "https://example.test/board"},
		Card{ID: "b2", Kind: "browser", Name: "Swarm", URL: "https://example.test/swarm"},
		Card{ID: "b3", Kind: "browser", Name: "Notes", URL: "https://example.test/notes"},
		Card{ID: "b4", Kind: "browser", Name: "Console", URL: "https://example.test/console"},
	)
	s.Activity = map[string]Activity{"quinn": {Phase: "thinking"}, "pike": {Phase: "thinking"}}
	return s
}

func pipAct(s *Store, agent, card string, at time.Time) {
	s.applyUseSignal([]byte(signalJSON(agent, "click", 300, 200, `,"card":"`+card+`"`)), at)
}

func TestAnAgentOperatingACardRaisesAPip(t *testing.T) {
	s := pipStore(t)
	now := time.Now()
	pipAct(s, "quinn", "b1", now)
	s.pipUpdate(now.Add(time.Second))
	if len(s.pip.items) != 1 || s.pip.items[0].card != "b1" || s.pip.items[0].agent != "quinn" {
		t.Fatalf("pips: %+v", s.pip.items)
	}
	if !s.pip.items[0].landAt.IsZero() {
		t.Fatal("it left while its agent still works")
	}
	// A second card: two, newest last.
	pipAct(s, "pike", "b2", now.Add(2*time.Second))
	s.pipUpdate(now.Add(3 * time.Second))
	if len(s.pip.items) != 2 || s.pip.items[1].card != "b2" {
		t.Fatalf("pips: %+v", s.pip.items)
	}
}

func TestAPipLeavesWhenItsAgentRestsOrWaits(t *testing.T) {
	s := pipStore(t)
	now := time.Now()
	pipAct(s, "quinn", "b1", now)
	s.pipUpdate(now.Add(time.Second))
	s.Activity["quinn"] = Activity{Phase: "idle"}
	s.pipUpdate(now.Add(2 * time.Second))
	if s.pip.items[0].landAt.IsZero() {
		t.Fatal("an idle agent's PiP stayed")
	}
	s.pipUpdate(now.Add(2*time.Second + pipLandFor + time.Millisecond))
	if len(s.pip.items) != 0 {
		t.Fatalf("the flown PiP stayed: %+v", s.pip.items)
	}
	// Waiting is a reason to hand it over too, and the card says so.
	pipAct(s, "pike", "b2", now)
	s.pipUpdate(now.Add(time.Second))
	s.Activity["pike"] = Activity{Phase: "waiting"}
	s.pipUpdate(now.Add(2 * time.Second))
	if len(s.pip.items) != 1 || !s.pip.items[0].needs || s.pip.items[0].landAt.IsZero() {
		t.Fatalf("a waiting agent's PiP: %+v", s.pip.items)
	}
}

func TestAtMostThreePipsAndTheOldestLeaves(t *testing.T) {
	s := pipStore(t)
	now := time.Now()
	for i, card := range []string{"b1", "b2", "b3", "b4"} {
		pipAct(s, "quinn", card, now.Add(time.Duration(i)*time.Second))
		s.pipUpdate(now.Add(time.Duration(i)*time.Second + time.Millisecond))
	}
	live := 0
	for _, it := range s.pip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	if live != pipMax {
		t.Fatalf("live pips: %d (%+v)", live, s.pip.items)
	}
	if s.pip.find("b1") == nil || s.pip.find("b1").landAt.IsZero() {
		t.Fatal("the oldest did not leave")
	}
}

func TestTheDockDrawsInTheAgentsView(t *testing.T) {
	s := pipStore(t)
	now := time.Now()
	pipAct(s, "quinn", "b1", now)
	img := ui.Render(s.View, 1180, 760, 1)
	if img == nil {
		t.Fatal("no frame")
	}
	// The dock holds one item and asks for another frame while it lives.
	if len(s.pip.items) != 1 {
		t.Fatalf("pips after a frame: %+v", s.pip.items)
	}
}
