package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Owner 12-19 L357: the line beside a teammate reads its model too, and a press on it changes
// the model and effort.
func TestAgentMetaReadsTheModel(t *testing.T) {
	str := func(v string) *string { return &v }
	for _, c := range []struct {
		harness string
		t       *AgentTuning
		want    string
	}{
		{"claude", nil, "Claude Code · —"},
		{"claude", &AgentTuning{Effort: str("high")}, "Claude Code · High"},
		{"claude", &AgentTuning{Model: str("claude-opus-5-5"), Effort: str("high")}, "Claude Code · opus · High"},
		{"claude", &AgentTuning{Model: str("group/smart"), Effort: str("xhigh")}, "Claude Code · smart · XHigh"},
		{"codex", &AgentTuning{Model: str("gpt-6-astra")}, "Codex · gpt-6-astra · —"},
		{"claude", &AgentTuning{Model: str("<synthetic>")}, "Claude Code · —"},
	} {
		if got := agentMetaWords(c.harness, c.t); got != c.want {
			t.Errorf("%s %+v: %q, want %q", c.harness, c.t, got, c.want)
		}
	}
}

func TestAgentTuneLineOpensTheTune(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(390, 844)
	atRest(t, s, tt)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) == 0 {
		t.Fatal("no agents")
	}
	var state AgentTuningState
	if err := json.Unmarshal([]byte(`{"harness":"claude","knobs":["model","effort"],"tuning":{"model":"claude-opus-5-5","effort":"high","at":100},"asks":[],"caveat":null,"records":["model","effort"]}`), &state); err != nil {
		t.Fatal(err)
	}
	s.cards.tags = map[string]*AgentTuning{}
	s.cards.tuning = map[string]*cardTuning{}
	for _, x := range ws.Agents {
		s.cards.tags[x.ID] = state.Tuning
		s.cards.tuning[x.ID] = &cardTuning{state: &state, phase: s.phaseOf(x.ID), read: true}
	}
	s.chatScroll.Y = 1 << 20
	settle(tt)
	settle(tt)
	// The last head in view: its line reads the model.
	var label string
	var a FleetAgent
	for _, x := range ws.Agents {
		want := "Model and effort: " + agentMetaWords(x.Harness, state.Tuning)
		if r, ok := tt.Find(want); ok && r.H > 0 && r.Y > 60 && r.Y+r.H < 760 && strings.Contains(want, "opus") {
			label, a = want, x
		}
	}
	if label == "" {
		t.Fatalf("no line beside an agent reads its model: %q", tt.Texts())
	}
	must(t, tt.Click(label))
	for range 40 {
		tt.Frame()
		tt.Advance(16 * time.Millisecond)
	}
	shot(t, tt, "agent-tune-line.png")
	if s.cards.tune.id != a.ID {
		t.Fatalf("the press opened no tune: %q, want %q", s.cards.tune.id, a.ID)
	}
	r, ok := tt.Find("Model and effort")
	if !ok || r.H < 40 || r.Y < 60 || r.Y+r.H > 844 {
		t.Fatalf("the tune's dials do not stand in view: %v %+v", ok, r)
	}
	// Its effort's list opens in place, every level in reach.
	var eff string
	for _, n := range tt.AccessAll() {
		if strings.HasSuffix(n.Name, ": high") && !strings.Contains(n.Name, "Model") {
			eff = n.Name
		}
	}
	if eff == "" {
		t.Fatalf("no effort dial in the tune: %q", tt.Texts())
	}
	must(t, tt.Click(eff))
	settle(tt)
	shot(t, tt, "agent-tune-effort.png")
	if r, ok := tt.Find("max"); !ok || r.H <= 0 || r.Y < 60 {
		t.Fatalf("the effort list does not show max: %v %+v", ok, r)
	}
}
