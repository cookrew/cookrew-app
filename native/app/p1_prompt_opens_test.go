package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// Folded, Enter opens the box and a pasted picture opens it with the picture in
// the draft (enter-opens.ts); a key a field has is the field's.
func TestP1FoldedPromptOpens(t *testing.T) {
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
	tt.Frame()
	tt.Frame()
	if s.pr.open || s.pr.pinned {
		t.Fatal("the box was open before anything was pressed")
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if !s.pr.open {
		t.Fatal("Enter did not open the folded box")
	}
	// Folded again, a picture pasted anywhere opens it, attached.
	s.foldPrompt()
	s.pr.focus = false
	tt.Frame()
	tt.Frame()
	tt.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, []byte("\x89PNG\r\n\x1a\nx")))))
	tt.Key(ui.Super, ui.KeyV)
	tt.Frame()
	if !s.pr.open {
		t.Fatal("a pasted picture did not open the folded box")
	}
	to, _ := s.promptTo()
	draft := s.promptDraft(to)
	pump("the picture in the draft", func() bool { tt.Frame(); return strings.Contains(*draft, "/tmp/att/") })
	// Words on the clipboard open nothing: the paste was only for pictures.
	s.foldPrompt()
	s.pr.focus = false
	tt.Frame()
	tt.Frame()
	tt.SetClipboard("just words")
	tt.Key(ui.Super, ui.KeyV)
	tt.Frame()
	if s.pr.open {
		t.Fatal("words on the clipboard opened the box")
	}
	// Under the workspace wall, Enter is the wall's (it picks a screen): the box stays folded.
	s.wall = &workspaceWall{}
	tt.Frame()
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if s.pr.open {
		t.Fatal("Enter under the wall opened the box")
	}
	s.wall = nil
	tt.Frame()
	// In the card's reply, Enter is the reply's: the box stays folded.
	if err := tt.Click("Reviewer, working"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click("Quick reply to Reviewer"); err != nil {
		t.Fatal(err)
	}
	tt.Type("hi")
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if s.pr.open {
		t.Fatal("Enter in the card's reply opened the box")
	}
}
