package app

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// AttachButton.tsx · attachFilesToTerminal: files dropped on an agent's live terminal go in as
// their quoted paths, one bracketed paste the agent reads them from.
func TestFilesDroppedOnTheTerminal(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no crew")
		}
	}
	s.openFull("rr-reviewer")
	s.look = LookLive
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	tt.Frame()
	if !tt.DropFiles(400, 300, "/tmp/My File.png", "/tmp/notes.md") {
		t.Fatal("the terminal took no files")
	}
	tt.Frame()
	want := "rr-reviewer:\x1b[200~/tmp/My\\ File.png /tmp/notes.md \x1b[201~"
	deadline := time.Now().Add(5 * time.Second * testSlow)
	for !strings.Contains(src.typedNow(), want) {
		if time.Now().After(deadline) {
			t.Fatalf("typed %q, want %q", src.typedNow(), want)
		}
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
}
