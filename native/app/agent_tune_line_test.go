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
	settle(tt)
	// The conversation says who and how they are, not what they run (owner 12-28: one simple page).
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, "Model and effort: ") {
			t.Fatalf("the feed still carries the model's line: %q", n.Name)
		}
	}
	// In full, the agent's head reads the model.
	a := ws.Agents[0]
	s.openFull(a.ID)
	settle(tt)
	settle(tt)
	label := "Model and effort: " + agentMetaWords(a.Harness, state.Tuning)
	if r, ok := tt.Find(label); !ok || r.H <= 0 {
		t.Fatalf("the head in full does not read its model: %q", tt.Texts())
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

// Owner 12-19 L357: 长按agent和@的效果一致 — a long press on an agent puts "@Name" in the box at the
// caret, as the "@" picker's row does, and the box takes the focus.
func TestLongPressAnAgentAtsIt(t *testing.T) {
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	s, tt, cancel := slipsStore(t)
	defer cancel()
	s.shell.chatTour = "done"
	tt.SetSize(390, 1100) // tall enough for a name under the last turn's card to stand in view
	atRest(t, s, tt)
	s.chatScroll.Y = 1 << 20
	settle(tt)
	ws := s.openWorkspace()
	var a FleetAgent
	var r struct{ X, Y, W, H float32 }
	for _, x := range ws.Agents {
		if f, ok := tt.Find(x.Name); ok && f.H > 0 && f.Y > 140 && f.Y < 700 {
			a = x
			r.X, r.Y, r.W, r.H = f.X, f.Y, f.W, f.H
		}
	}
	if a.ID == "" {
		t.Fatalf("no agent's face in view: %q", tt.Texts())
	}
	full := s.full
	x, y := r.X+r.W/2, r.Y+r.H/2
	tt.FingerDown(x, y)
	tt.Advance(700 * time.Millisecond)
	tt.Frame()
	tt.FingerUp(x, y)
	for range 6 {
		tt.Advance(16 * time.Millisecond)
		tt.Frame()
	}
	shot(t, tt, "long-press-at.png")
	if want := "@" + a.Name + " "; s.pr.shown != want {
		t.Fatalf("a long press on %s left the box with %q, want %q", a.Name, s.pr.shown, want)
	}
	if s.full != full {
		t.Fatalf("a long press opened %q in full, as a tap does", s.full)
	}
	// Again, after words typed at the caret: spaced from them.
	tt.Type("look")
	settle(tt)
	s.atAgent(a.Name)
	settle(tt)
	if want := "@" + a.Name + " look @" + a.Name + " "; s.pr.shown != want {
		t.Fatalf("after words the box reads %q, want %q", s.pr.shown, want)
	}
}

func TestAtInsertSpacing(t *testing.T) {
	for _, c := range []struct {
		words string
		caret int
		want  string
	}{
		{"", 0, "@A "},
		{"hi", 2, " @A "},
		{"hi ", 3, "@A "},
		{"hi there", 2, " @A"},
	} {
		if got := atInsert("@A", c.words, c.caret); got != c.want {
			t.Errorf("%q at %d: %q, want %q", c.words, c.caret, got, c.want)
		}
	}
}

// On a desk, in the classic look, the line in the head of an agent in full opens its tune too.
func TestDeskAgentTuneLineOpensTheTune(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	var state AgentTuningState
	if err := json.Unmarshal([]byte(`{"harness":"claude","knobs":["model","effort"],"tuning":{"model":"claude-opus-5-5","effort":"high","at":100},"asks":[],"caveat":null,"records":["model","effort"]}`), &state); err != nil {
		t.Fatal(err)
	}
	s.cards.tags = map[string]*AgentTuning{}
	s.cards.tuning = map[string]*cardTuning{}
	ws := s.openWorkspace()
	for _, x := range ws.Agents {
		s.cards.tags[x.ID] = state.Tuning
		s.cards.tuning[x.ID] = &cardTuning{state: &state, phase: s.phaseOf(x.ID), read: true}
	}
	settle()
	a := ws.Agents[0]
	s.openFull(a.ID)
	settle()
	settle()
	label := "Model and effort: " + agentMetaWords(a.Harness, state.Tuning)
	if r, ok := tt.Find(label); !ok || r.H <= 0 {
		t.Fatalf("no tune line in the classic head: %q", tt.Texts())
	}
	must(t, tt.Click(label))
	settle()
	settle()
	shot(t, tt, "desk-tune.png")
	if s.cards.tune.id != a.ID {
		t.Fatalf("the press opened no tune: %q", s.cards.tune.id)
	}
	if r, ok := tt.Find("Model and effort"); !ok || r.H < 40 {
		t.Fatalf("the tune's dials do not stand in view: %v %+v", ok, r)
	}
}
