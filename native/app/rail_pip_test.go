package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-09: the artifact an agent is operating rises in the pinned rail's bottom right; the newest
// in front; when it finishes or waits on the owner it flies to the bar's artifacts group.

func railPipStore(t *testing.T) *Store {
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

func railPipAct(s *Store, agent, card string, at time.Time) {
	s.applyUseSignal([]byte(signalJSON(agent, "click", 300, 200, `,"card":"`+card+`"`)), at)
}

func TestAnAgentOperatingACardRisesInTheRail(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now.Add(time.Second))
	if len(s.railPip.items) != 1 || s.railPip.items[0].card != "b1" || s.railPip.items[0].agent != "quinn" {
		t.Fatalf("pictures: %+v", s.railPip.items)
	}
	railPipAct(s, "pike", "b2", now.Add(2*time.Second))
	s.railPipUpdate(now.Add(3 * time.Second))
	if len(s.railPip.items) != 2 || s.railPip.items[1].card != "b2" {
		t.Fatalf("pictures: %+v", s.railPip.items)
	}
}

func TestAPictureLeavesWhenItsAgentRestsOrWaits(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now.Add(time.Second))
	// An idle blip between turns is not a reason to leave (it made the picture flicker).
	s.Activity["quinn"] = Activity{Phase: "idle"}
	s.railPipUpdate(now.Add(2 * time.Second))
	if !s.railPip.items[0].landAt.IsZero() {
		t.Fatal("an idle blip sent the picture away")
	}
	// Quiet for the whole window: it goes.
	s.railPipUpdate(now.Add(railPipQuiet + time.Second))
	if s.railPip.items[0].landAt.IsZero() {
		t.Fatal("a quiet picture stayed")
	}
	s.railPipUpdate(now.Add(railPipQuiet + time.Second + railPipLandFor + time.Millisecond))
	if len(s.railPip.items) != 0 {
		t.Fatalf("the flown picture stayed: %+v", s.railPip.items)
	}
	later := now.Add(railPipLiveFor + 2*time.Second)
	railPipAct(s, "pike", "b2", later)
	s.railPipUpdate(later.Add(time.Second))
	s.Activity["pike"] = Activity{Phase: "waiting"}
	s.railPipUpdate(later.Add(2 * time.Second))
	if len(s.railPip.items) != 1 || !s.railPip.items[0].needs || s.railPip.items[0].landAt.IsZero() {
		t.Fatalf("a waiting agent's picture: %+v", s.railPip.items)
	}
}

func TestAtMostThreePicturesAndTheOldestLeaves(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	for i, card := range []string{"b1", "b2", "b3", "b4"} {
		railPipAct(s, "quinn", card, now.Add(time.Duration(i)*time.Second))
		s.railPipUpdate(now.Add(time.Duration(i)*time.Second + time.Millisecond))
	}
	live := 0
	for _, it := range s.railPip.items {
		if it.landAt.IsZero() {
			live++
		}
	}
	if live != railPipMax {
		t.Fatalf("live pictures: %d (%+v)", live, s.railPip.items)
	}
	if old := s.railPip.find("b1"); old == nil || old.landAt.IsZero() {
		t.Fatal("the oldest did not leave")
	}
}

func TestTheRailDrawsThePictures(t *testing.T) {
	s := railPipStore(t)
	now := time.Now()
	railPipAct(s, "quinn", "b1", now)
	s.railPipUpdate(now)
	k := InkOf(s.Skin, false)
	box := railBox{geo: deskRail, x: 880, y: 60, w: 300, h: 640}
	img := ui.Render(func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(k.Paper)
		s.railPipView(c, k, box, 300, 640)
	}, 1180, 760, 1)
	if img == nil || len(s.railPip.items) != 1 {
		t.Fatalf("rail pictures after a frame: %+v", s.railPip.items)
	}
}
