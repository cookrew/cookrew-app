package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// The card's quick reply takes pictures and files as the prompt does
// (quick-reply.tsx · usePromptAttach): ⌘V with a picture on the clipboard saves
// it and puts its path in the agent's draft; files dropped on the reply go in as
// paths. Both land in the draft the prompt keeps for that agent.
func TestP1CardReplyTakesFiles(t *testing.T) {
	src := &promptSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	pump := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("waiting for %s", what)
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
	tt.Frame()
	if err := tt.Click("Quick reply to Reviewer"); err != nil {
		t.Fatal(err)
	}
	draft := s.draftOf("rr-reviewer")
	png := []byte("\x89PNG\r\n\x1a\nnot really")
	tt.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, png))))
	tt.Key(ui.Super, ui.KeyV)
	pump("the pasted picture in the draft", func() bool { tt.Frame(); return strings.Contains(*draft, "/tmp/att/") })
	if strings.Contains(*draft, "not really") {
		t.Fatalf("the picture's bytes went in as words: %q", *draft)
	}
	r, ok := tt.Find("Quick reply to Reviewer")
	if !ok {
		t.Fatal("no reply box")
	}
	if !tt.DropFiles(r.X+r.W/2, r.Y+r.H/2, "/tmp/brief notes.md") {
		t.Fatal("the reply took no files")
	}
	tt.Frame()
	pump("the dropped file in the draft", func() bool { tt.Frame(); return strings.Contains(*draft, "brief") })
	if !strings.Contains(*draft, `/tmp/brief\ notes.md`) && !strings.Contains(*draft, "/tmp/brief notes.md") {
		t.Fatalf("draft %q", *draft)
	}
}
