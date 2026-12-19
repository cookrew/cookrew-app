package app

import (
	"strings"
	"testing"
)

// EMPTY STAGE STARTERS (owner 12-20 L387): nobody active, the chat page offers starters over the
// box; a press picks a new agent and puts its brief in the box, another press swaps it, and the
// starters go once an agent is active.
func TestEmptyStageStartersFillTheBox(t *testing.T) {
	s, src, tt, _, cancel := atPickStore(t)
	defer cancel()
	ws := s.openWorkspace()
	if ws == nil {
		t.Fatal("no workspace in the fixture")
	}
	crew := ws.Agents
	ws.Agents = nil // nobody: the feed is empty
	tt.Frame()
	tt.Frame()
	first, second := emptyStarters[0], emptyStarters[1]
	if !hasLabel(tt, first.title) || !hasLabel(tt, second.title) {
		t.Fatalf("no starters over an empty feed: %q", tt.Texts())
	}
	chip, _ := tt.Find(first.title)
	box, _ := tt.Find("Message the agents")
	if chip.Y > box.Y {
		t.Fatalf("the starters stand under the box: chip %+v box %+v", chip, box)
	}
	shot(t, tt, "empty-starters.png")

	must(t, tt.Click(first.title))
	tt.Frame()
	tt.Frame()
	if !s.pr.newPick || s.pr.shown != first.brief {
		t.Fatalf("the starter did not pick a new agent with its brief: newPick %v words %q", s.pr.newPick, s.pr.shown)
	}
	for _, want := range []string{"self-contained HTML", "no server", "#agent-rules", "cookrew browser create file://"} {
		if !strings.Contains(first.brief, want) {
			t.Fatalf("the brief does not ask for %q: %q", want, first.brief)
		}
	}
	src.deepSource.mu.Lock()
	made := len(src.deepSource.made)
	src.deepSource.mu.Unlock()
	if made != 0 {
		t.Fatal("a starter made an agent before Enter")
	}
	shot(t, tt, "empty-starter-taken.png")

	// Another starter swaps the brief rather than adding to it.
	must(t, tt.Click(second.title))
	tt.Frame()
	tt.Frame()
	if s.pr.shown != second.brief {
		t.Fatalf("the second starter did not swap the words: %q", s.pr.shown)
	}

	// Words of the owner's own put the starters away; so does an active agent.
	if s.starterShown(0) != true {
		t.Fatal("a starter's brief in the box hid the starters")
	}
	s.pr.shown = "my own idea"
	if s.starterShown(0) {
		t.Fatal("the starters stand over the owner's own words")
	}
	s.pr.shown = ""
	if s.starterShown(1) {
		t.Fatal("the starters stand while an agent is active")
	}
	ws.Agents = crew
}
