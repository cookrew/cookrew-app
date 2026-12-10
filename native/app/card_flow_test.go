package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The card's two acts: a reply typed into the agent's terminal, and the
// agent closed after the sheet asks.
func TestCardReplyAndClose(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-ctx.Done():
				t.Fatalf("waiting for %s: machine %v ws %v act %d err %q", what, s.localMachine() != nil, s.Workspace != nil, len(s.Activity), s.Err)
			}
		}
	}
	pump("the crew", func() bool {
		return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.Activity) > 0
	})
	tt := ui.NewTester(s.View, 1180, 760)
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	if err := tt.Click("Quick reply to Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Type("Check the auth routes too")
	tt.Key(0, ui.KeyEnter)
	pump("the keys", func() bool { src.mu.Lock(); defer src.mu.Unlock(); return len(src.typed) == 2 })
	// Reviewer is a Codex agent: a send clears its box and puts the words in whole, then Enter on
	// its own (live_line.go · submitLine, live-line.ts · rebuildKeys).
	if got, want := strings.Join(src.typed, "|"), "rr-reviewer:"+rebuildKeys("Check the auth routes too")+"|rr-reviewer:\r"; got != want {
		t.Fatalf("typed %q, want %q", got, want)
	}
	if !tt.HasText("Check the auth routes too") || *s.draftOf("rr-reviewer") != "" {
		t.Fatalf("after send: %q, draft %q", tt.Texts(), *s.draftOf("rr-reviewer"))
	}

	if err := tt.Click("Remove Reviewer"); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Retire this agent?", "Reviewer · Codex", "It is working right now — that turn is lost. You can recover the agent from Agents."} {
		if !tt.HasText(want) {
			t.Errorf("sheet: missing %q in %q", want, tt.Texts())
		}
	}
	tt.Key(0, ui.KeyEscape)
	if s.closing != "" {
		t.Fatal("Escape did not cancel")
	}
	tt.Click("Remove Reviewer")
	if err := tt.Click("Retire agent"); err != nil {
		t.Fatal(err)
	}
	pump("the close", func() bool { return s.closing == "" })
	tt.Frame()
	if strings.Join(src.removed, ",") != "rr-reviewer" || tt.HasText("Reviewer") {
		t.Fatalf("removed %v, texts %q", src.removed, tt.Texts())
	}
}
