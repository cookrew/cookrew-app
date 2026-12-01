package app

import (
	"context"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// user-input.ts with pane-size.ts · openedAt: a terminal opened right after the owner pressed
// anything is theirs to size; one the view mounts on its own is not.
func TestOpenedByAPressOwnsTheSize(t *testing.T) {
	for _, pressed := range []bool{true, false} {
		src := &accountSource{fx: loadFixture(t)}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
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
		tt := ui.NewTester(s.View, 1180, 760)
		tt.Frame()
		if pressed {
			tt.Press(40, 400) // bare paper: a press that opens nothing itself
			tt.Release(40, 400)
		}
		s.openFull("rr-reviewer")
		s.look = LookLive
		tt.Frame()
		if s.term == nil || s.term.Err != nil {
			t.Fatalf("no terminal: %+v", s.term)
		}
		if got := s.term.owns(); got != pressed {
			t.Errorf("pressed %v: the viewer owns the size %v", pressed, got)
		}
		cancel()
	}
}
