package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// fakeSource answers like a daemon with one workspace.
type fakeSource struct{ changes chan source.Change }

func (f *fakeSource) Workspace(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"name":"cookrew-dev","dir":"/w","dirs":["/w"],"nodes":[{},{},{}],"connections":[]}`), nil
}
func (f *fakeSource) Workspaces(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`[]`), nil
}
func (f *fakeSource) Follow(ctx context.Context, fn func(source.Change)) {
	for {
		select {
		case <-ctx.Done():
			return
		case c := <-f.changes:
			fn(c)
		}
	}
}

func TestStoreFollowsSource(t *testing.T) {
	s := &Store{}
	src := &fakeSource{changes: make(chan source.Change, 2)}
	updates := make(chan func(), 8)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	src.changes <- source.Change{Kind: source.LinkChanged, Payload: json.RawMessage(`"live"`)}

	// Apply updates on "the main thread" (this goroutine), as Window.Update does.
	deadline := time.After(2 * time.Second)
	for s.Workspace == nil || s.Link != "live" {
		select {
		case fn := <-updates:
			fn()
		case <-deadline:
			t.Fatalf("store %+v", s)
		}
	}
	tt := ui.NewTester(s.View, 480, 360)
	for _, want := range []string{"Cookrew", "link: live", "cookrew-dev", "3 cards · /w"} {
		if !tt.HasText(want) {
			t.Errorf("missing %q in %q", want, tt.Texts())
		}
	}

	src.changes <- source.Change{Kind: source.WorkspaceChanged, Payload: json.RawMessage(`{"name":"renamed","dir":"/w","nodes":[]}`)}
	select {
	case fn := <-updates:
		fn()
	case <-time.After(2 * time.Second):
		t.Fatal("no change")
	}
	tt = ui.NewTester(s.View, 480, 360)
	if !tt.HasText("renamed") || !tt.HasText("0 cards · /w") {
		t.Errorf("after change: %q", tt.Texts())
	}
}
