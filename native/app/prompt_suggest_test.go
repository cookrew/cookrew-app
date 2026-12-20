package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// atPickStore is the chat page with loose words, two harnesses to make agents of, and the box focused.
func atPickStore(t *testing.T) (*Store, *looseSource, *ui.Tester, func(string, func() bool), func()) {
	s, src, tt, pump, cancel := looseStore(t)
	s.pr.presets = []source.Preset{{Name: "Claude Code"}, {Name: "Codex"}}
	s.pr.presetsAsked = true
	s.pr.focus = true
	tt.Frame()
	tt.Frame()
	return s, src, tt, pump, cancel
}

func typeIn(tt *ui.Tester, s *Store, words string) {
	tt.Type(words)
	tt.Frame()
	tt.Frame()
}

// ONE PICKER FOR @ (owner 12-17: 「@ 弹窗…统一采用第二个图这种，直接能搜索到对应的agent，也可以选不同的
// harness」): "@" opens the "Send to…" look, agents by face and state then NEW AGENT by harness;
// the words after it search both. A harness taken makes the box a new agent's, on the chat page
// too, where words with no @ would wait at the foot.
func TestAtPicksAnAgentOrANewOne(t *testing.T) {
	s, src, tt, pump, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "@")
	if !hasLabel(tt, "Send to") {
		t.Fatalf("no picker for @: %q", tt.Texts())
	}
	texts := strings.Join(tt.Texts(), "\n")
	for _, want := range []string{"NEW AGENT", "Claude Code", "Codex", "Reviewer"} {
		if !strings.Contains(texts, want) {
			t.Fatalf("the @ picker has no %q: %q", want, tt.Texts())
		}
	}
	shot(t, tt, "at-picker.png")
	// The words after @ search: "co" keeps Codex (a harness) and drops the agents that do not match.
	typeIn(tt, s, "co")
	if _, ok := tt.Find("Codex, new agent"); !ok {
		t.Fatalf("@co lost Codex: %q", tt.Texts())
	}
	if _, ok := tt.Find("Reviewer, agent, working"); ok {
		t.Fatal("@co still shows Reviewer")
	}
	must(t, tt.Click("Codex, new agent"))
	tt.Frame()
	tt.Frame()
	if !s.pr.newPick || s.promptHarness() != "Codex" || strings.TrimSpace(s.pr.shown) != "" {
		t.Fatalf("taking Codex: newPick %v harness %q words %q", s.pr.newPick, s.promptHarness(), s.pr.shown)
	}
	// The capsule's agents half wears the pick in its dashed ring (owner 12-18 L302).
	if s.newPickHarness() != "Codex" || !labelHas(tt, "new Codex agent picked") {
		t.Fatalf("the capsule does not wear the Codex pick: %q", tt.Texts())
	}
	shot(t, tt, "at-new-pick.png")
	// made is deepSource's, under its own lock (looseSource's mu is another one).
	made := func() []map[string]any {
		src.deepSource.mu.Lock()
		defer src.deepSource.mu.Unlock()
		return append([]map[string]any(nil), src.deepSource.made...)
	}
	before := len(made())
	*s.promptDraft("") = "看一下登录页"
	s.promptSubmit("", s.promptRows())
	pump("the new agent", func() bool { return len(made()) > before })
	// It takes the words waiting at the foot into its first prompt (owner 12-18).
	if _, ok := made()[before]["loose"]; !ok {
		t.Fatalf("the new agent was made without the waiting words: %v", made()[before])
	}
	if len(s.loose.words)+len(s.loose.sending) != 0 {
		t.Fatal("the words waited at the foot instead of making the agent")
	}
	if s.pr.newPick {
		t.Fatal("the pick outlived its send: the next words would make another agent")
	}
}

// Backspace in the empty box takes the pick back: the words wait at the foot again.
func TestAtNewPickTakenBack(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "@cod")
	must(t, tt.Click("Codex, new agent"))
	tt.Frame()
	tt.Frame()
	tt.Key(0, ui.KeyBackspace)
	tt.Frame()
	if s.pr.newPick {
		t.Fatal("Backspace kept the new agent")
	}
	if !hasLabel(tt, "Message the agents") {
		t.Fatalf("the box is not the chat page's again: %q", tt.Texts())
	}
}

// ONE WAY TO A NEW AGENT (owner 12-18 L302): an @ after words offers NEW AGENT as one opening
// them does, and taking a harness keeps the words before the @.
func TestAtMidSentenceOffersANewAgentToo(t *testing.T) {
	rows := []whoRow{{ID: "a", Name: "Reviewer", Status: "working"}, {ID: "b", Name: "Planner", Status: "waiting", LastActivityAt: 1}}
	hs := []string{"Claude Code", "Codex"}
	_, opts := suggestionsIn("@", rows, nil, hs)
	if len(opts) != 4 || opts[0].name != "Planner" || opts[2].kind != "new" {
		t.Fatalf("@ at the start: %+v", opts)
	}
	_, mid := suggestionsIn("ask @", rows, nil, hs)
	if len(mid) != len(opts) {
		t.Fatalf("a mid-sentence @ offers %+v, one at the start %+v", mid, opts)
	}
	if _, cl := suggestionsIn("tell @cl", rows, nil, hs); len(cl) != 1 || cl[0].kind != "new" || cl[0].name != "Claude Code" {
		t.Fatalf("a mid-sentence @cl offers %+v", cl)
	}
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "fix the bubble @cod")
	must(t, tt.Click("Codex, new agent"))
	tt.Frame()
	tt.Frame()
	if !s.pr.newPick || s.promptHarness() != "Codex" || strings.TrimSpace(s.pr.shown) != "fix the bubble" {
		t.Fatalf("taking Codex mid-sentence: newPick %v harness %q words %q", s.pr.newPick, s.promptHarness(), s.pr.shown)
	}
}

// The capsule's + NEW is the same pick: the box takes the harness and nothing is made until Enter.
func TestCapsuleNewPicksLikeAt(t *testing.T) {
	s, src, tt, _, cancel := atPickStore(t)
	defer cancel()
	typeIn(tt, s, "look at the login page")
	s.p6.pending, s.p6.pendingNew = "agents", "agents"
	tt.Frame()
	tt.Frame()
	must(t, tt.Click("New Codex agent"))
	tt.Frame()
	tt.Frame()
	src.deepSource.mu.Lock()
	made := len(src.deepSource.made)
	src.deepSource.mu.Unlock()
	if made != 0 || !s.pr.newPick || s.promptHarness() != "Codex" || s.p6.pending != "" {
		t.Fatalf("+ NEW → Codex: made %d newPick %v harness %q list %q", made, s.pr.newPick, s.promptHarness(), s.p6.pending)
	}
	if strings.TrimSpace(s.pr.shown) != "look at the login page" || s.newPickHarness() != "Codex" {
		t.Fatalf("the words %q or the capsule's pick %q went", s.pr.shown, s.newPickHarness())
	}
	shot(t, tt, "capsule-new-pick.png")
}

func labelHas(tt *ui.Tester, part string) bool {
	for _, n := range tt.AccessAll() {
		if strings.Contains(n.Name, part) {
			return true
		}
	}
	return false
}

// # lists the Shelf's notes and browsers in the picker's look, and taking one still writes "#Name ".
func TestHashPicksFromTheShelf(t *testing.T) {
	s, _, tt, _, cancel := atPickStore(t)
	defer cancel()
	arts := s.promptArtifacts()
	if len(arts) == 0 {
		t.Skip("no notes or browsers in the fixture")
	}
	typeIn(tt, s, "#")
	if !hasLabel(tt, "Shelf") || !strings.Contains(strings.Join(tt.Texts(), "\n"), "SHELF") {
		t.Fatalf("no Shelf picker for #: %q", tt.Texts())
	}
	shot(t, tt, "hash-picker.png")
	first := s.shelfFirst(arts)[0]
	must(t, tt.Click(first.Name+", "+first.Kind))
	tt.Frame()
	tt.Frame()
	if want := "#" + first.Name + " "; s.pr.shown != want {
		t.Fatalf("took %q, want %q", s.pr.shown, want)
	}
	if out, _ := saidAs(s.pr.shown+"看看", "", arts, s.promptRows()); !strings.HasPrefix(out, "cookrew "+first.Kind+" ") {
		t.Fatalf("# is no longer said as its command: %q", out)
	}
}

// On a phone the picker fits the screen over the box and its tray.
func TestAtPickerOnAPhone(t *testing.T) {
	s, _, _, _, cancel := atPickStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	s.pr.focus = true
	tt.Frame()
	tt.Frame()
	typeIn(tt, s, "@")
	tt.Frame()
	r, ok := tt.Find("Codex, new agent")
	if !ok {
		t.Fatalf("no picker on a phone: %q", tt.Texts())
	}
	if r.X < 0 || r.X+r.W > 390 {
		t.Fatalf("the picker runs off the phone: %+v", r)
	}
	shot(t, tt, "at-picker-phone.png")
}

// A NEW AGENT IS TUNED AS AN AGENT IS: once "@" picks a harness on the chat page, the box wears the
// model · effort chip an agent's box does, and the agent is made on what it says. The box that speaks
// to nobody (loose words wait) has none.
func TestNewPickHasModelAndEffort(t *testing.T) {
	s, src, tt, pump, cancel := atPickStore(t)
	defer cancel()
	s.pr.presets = []source.Preset{{Name: "Claude Code", Command: "claude"}, {Name: "Codex"}}
	tt.Frame()
	tt.Frame()
	tuneLabel := func() string {
		for _, l := range tt.Texts() {
			if strings.HasPrefix(l, "The new agent's model and effort: ") {
				return l
			}
		}
		return ""
	}
	if l := tuneLabel(); l != "" {
		t.Fatalf("the box speaking to nobody wears a new agent's tune: %q", l)
	}
	typeIn(tt, s, "@cl")
	must(t, tt.Click("Claude Code, new agent"))
	tt.Frame()
	tt.Frame()
	l := tuneLabel()
	if !s.pr.newPick || l == "" {
		t.Fatalf("picked Claude Code: newPick %v, no model · effort chip: %q", s.pr.newPick, tt.Texts())
	}
	must(t, tt.Click(l))
	tt.Frame()
	tt.Frame()
	must(t, tt.Click("opus"))
	tt.Frame()
	tt.Frame()
	// A model pick closes the menu (owner 12-15); the chip reads it and opens again for the effort.
	must(t, tt.Click(tuneLabel()))
	tt.Frame()
	tt.Frame()
	must(t, tt.Click("high"))
	tt.Frame()
	tt.Frame()
	shot(t, tt, "new-pick-tune.png")
	made := func() []map[string]any {
		src.deepSource.mu.Lock()
		defer src.deepSource.mu.Unlock()
		return append([]map[string]any(nil), src.deepSource.made...)
	}
	before := len(made())
	*s.promptDraft("") = "看一下登录页"
	s.promptSubmit("", s.promptRows())
	pump("the new agent", func() bool { return len(made()) > before })
	if tune, _ := made()[before]["tune"].(LaunchTune); tune != (LaunchTune{Model: "opus", Effort: "high"}) {
		t.Fatalf("the new agent was made on %+v, not opus · high", made()[before]["tune"])
	}
}
