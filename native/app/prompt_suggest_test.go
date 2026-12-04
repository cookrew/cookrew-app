package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// "@…" and "#…" typed into the box offer the names they could become, as the console's box
// does (GlobalPrompt.tsx · the suggestion list): ↑ ↓ move, ⏎ or Tab takes one, Esc puts the
// list away until the words change, a tap takes one; what is taken is the whole name and a
// space, and it is sent as the command that reaches it.
func TestPromptSuggestsNames(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(tt.Click("Reviewer, working"))
	must(tt.Click("Open Reviewer in full"))
	tt.Frame()
	must(tt.Click("Prompt Reviewer"))
	tt.Frame()

	// "@pl": the agent it could become, ⏎ takes it.
	tt.Type("ask @pl")
	tt.Frame()
	if !tt.HasText("Planner") || !tt.HasText("AGENT") {
		t.Fatalf("no agents offered for @pl: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if s.pr.shown != "ask @Planner " {
		t.Fatalf("⏎ took %q", s.pr.shown)
	}
	if tt.HasText("AGENT") {
		t.Fatalf("the list stayed after the pick: %q", tt.Texts())
	}

	// "#rel": the notes and browsers, ↓ moves, Tab takes.
	tt.Type("#rel")
	tt.Frame()
	if !tt.HasText("release-checklist") || !tt.HasText("Release notes") || !tt.HasText("NOTE") || !tt.HasText("BROWSER") {
		t.Fatalf("no artifacts offered for #rel (shown %q): %q", s.pr.shown, tt.Texts())
	}
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	tt.Key(0, ui.KeyTab)
	tt.Frame()
	if s.pr.shown != "ask @Planner #Release notes " {
		t.Fatalf("↓ Tab took %q", s.pr.shown)
	}

	// "@": every agent; Esc puts the list away and keeps the box and its words.
	tt.Type("@")
	tt.Frame()
	if !tt.HasText("Checker") || !tt.HasText("AGENT") {
		t.Fatalf("no agents offered for @: %q", tt.Texts())
	}
	open := s.pr.open
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if tt.HasText("AGENT") || s.pr.open != open || !tt.Focused("Prompt Reviewer") || s.pr.shown != "ask @Planner #Release notes @" {
		t.Fatalf("Esc: open %v → %v, shown %q, %q", open, s.pr.open, s.pr.shown, tt.Texts())
	}
	// The words change: the list is back, and a tap takes a name.
	tt.Type("ch")
	tt.Frame()
	if !tt.HasText("AGENT") {
		t.Fatalf("no list after the words changed: %q", tt.Texts())
	}
	must(tt.Click("Checker, agent"))
	tt.Frame()
	if s.pr.shown != "ask @Planner #Release notes @Checker " {
		t.Fatalf("the tap took %q", s.pr.shown)
	}
	if !tt.Focused("Prompt Reviewer") {
		t.Errorf("the box lost the focus to the tap")
	}

	// Sent, each name is the command that reaches it.
	tt.Key(0, ui.KeyEnter)
	w.pump("the words sent", func() bool {
		tt.Frame()
		return strings.Contains(w.src.typedNow(), `cookrew browser "Release notes"`)
	})
	got := w.src.typedNow()
	for _, want := range []string{`ask cookrew ask "Planner"`, `cookrew browser "Release notes"`, `cookrew ask "Checker"`} {
		if !strings.Contains(got, want) {
			t.Errorf("sent %q, missing %q", got, want)
		}
	}
}

// The list is the box's while it has the focus, and offers nothing a name could not become.
func TestPromptSuggestsOnlyWhatCouldBe(t *testing.T) {
	w := newPromptDropWorld(t)
	s, tt := w.s, w.tt
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Open Reviewer in full"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click("Prompt Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Type("mail me@zz #zz")
	tt.Frame()
	if tt.HasText("AGENT") || tt.HasText("NOTE") || tt.HasText("BROWSER") {
		t.Fatalf("a list for names nobody has: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter) // no list: Enter sends as it did
	w.pump("the words sent", func() bool { tt.Frame(); return strings.Contains(w.src.typedNow(), "mail me@zz #zz") })
	if s.pr.shown != "" {
		t.Fatalf("the box kept %q after sending", s.pr.shown)
	}
}
