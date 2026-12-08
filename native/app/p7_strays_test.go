package app

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// StrayPanes.tsx: the strays ref-p7-shots.mjs · strays names (change them together).
var p7Strays = []source.StrayPane{
	{Session: "cr-7f3a", Name: "Scout", TerminalID: "scout-1", WorkspaceName: "Release Room", Cwd: "~/release", Proved: true},
	{Session: "tmux-old-2"},
}

// The Board keeps its strays alert (End stops a process, which no web page may do):
// shown at rest, though the Board is otherwise only its search (owner 12-08).
func TestTheBoardKeepsItsStraysAlert(t *testing.T) {
	s := p7Board(t)
	s.board.strays = slices.Clone(p7Strays)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	if !tt.HasText("Scout") || !tt.HasText(boardSearchHint) {
		t.Fatalf("strays: %q", tt.Texts())
	}
}

// p7StraySource answers the stray list and ends a pane at once.
type p7StraySource struct {
	source.Source
	mu    sync.Mutex
	ended []string
	reads int
}

func (p *p7StraySource) StrayPanes(context.Context) ([]source.StrayPane, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.reads++
	var left []source.StrayPane
	for _, pane := range p7Strays {
		gone := false
		for _, e := range p.ended {
			gone = gone || e == pane.Session
		}
		if !gone {
			left = append(left, pane)
		}
	}
	return left, nil
}

func (p *p7StraySource) EndStrayPane(_ context.Context, session string) (source.ActionResult, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ended = append(p.ended, session)
	return source.ActionResult{OK: true}, nil
}

// END is one tap (no "End …?" step), and the list is read again after it.
func TestP7StrayEndIsOneTap(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 16)
	src := &p7StraySource{}
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Workspace: &Workspace{}, List: WorkspaceList{ActiveID: "demo-ws"}, src: src, ctx: ctx,
		update: func(fn func()) {
			select {
			case updates <- fn:
			case <-ctx.Done():
			}
		}}
	s.openBoard()
	// Its own copy: END deletes from the board's list in place.
	s.board.strays = slices.Clone(p7Strays)
	tt := ui.NewTester(s.View, 1180, 760)
	if !tt.HasText("Nothing proves this app started it, so it is left running.") || !tt.HasText("Release Room · ~/release") {
		t.Fatalf("rows: %q", tt.Texts())
	}
	if _, ok := tt.Find("End tmux-old-2"); ok {
		t.Fatal("an unproved pane offers END")
	}
	if err := tt.Click("End Scout"); err != nil {
		t.Fatal(err)
	}
	for {
		select {
		case fn := <-updates:
			fn()
			tt.Frame()
		case <-ctx.Done():
			t.Fatalf("ended %v strays %+v", src.ended, s.board.strays)
		}
		src.mu.Lock()
		done := len(src.ended) == 1 && src.reads > 0
		src.mu.Unlock()
		if done && len(s.board.strays) == 1 && s.board.ending == "" {
			break
		}
	}
	if src.ended[0] != "cr-7f3a" || tt.HasText("Scout") {
		t.Fatalf("ended %v, texts %q", src.ended, tt.Texts())
	}
}
