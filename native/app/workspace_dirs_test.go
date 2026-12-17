package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// dirSource is the demo cast with a workspace whose directories and brief change.
type dirSource struct {
	*accountSource
	mu    sync.Mutex
	dirs  []string
	brief string
	calls []string
}

func (d *dirSource) Workspaces(context.Context) (json.RawMessage, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return json.Marshal(map[string]any{"activeId": "demo-ws", "workspaces": []any{map[string]any{"id": "demo-ws", "name": "Release Room", "icon": "🗂", "dir": d.dirs[0], "dirs": d.dirs, "brief": d.brief}}})
}
func (d *dirSource) note(call string, fn func()) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.calls = append(d.calls, call)
	fn()
	return nil
}
func (d *dirSource) AddWorkspaceDir(_ context.Context, _, p string) error {
	return d.note("add "+p, func() { d.dirs = append(d.dirs, p) })
}
func (d *dirSource) RemoveWorkspaceDir(_ context.Context, _, p string) error {
	return d.note("remove "+p, func() {})
}
func (d *dirSource) SetPrimaryDir(_ context.Context, _, p string) error {
	return d.note("primary "+p, func() { d.dirs = append([]string{p}, d.dirs[:len(d.dirs)-1]...) })
}
func (d *dirSource) SetWorkspaceBrief(_ context.Context, _, b string) error {
	return d.note("brief "+b, func() { d.brief = b })
}
func (d *dirSource) SetTerminalDir(_ context.Context, id, p string) error {
	return d.note("cwd "+id+" "+p, func() {})
}

func TestWorkspaceDirectories(t *testing.T) {
	src := &dirSource{accountSource: &accountSource{fx: loadFixture(t)}, dirs: []string{"/w/release"}}
	// The store lives on this ctx: once it ends, the add's re-read is cancelled and the new row
	// never comes. Under -race the walk to the add alone takes 3–7s, so the deadline is testSlow's too.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	settle := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(200 * time.Millisecond):
				return
			}
		}
	}
	settle()
	tt := ui.NewTester(s.View, 1180, 760)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	s.openWorkspaceWall() // the ⋯ menu no longer offers it (owner 12-18)
	tt.Frame()
	// The wall opens on the previous workspace (openingPick); ← is the live one.
	if len(s.List.Workspaces) > 1 {
		tt.Key(0, ui.KeyLeft)
		tt.Frame()
	}
	for _, l := range []string{"Directories", "Workspace brief"} {
		must(tt.Click(l))
	}
	tt.Type("Ships v1.4")
	tt.Key(0, ui.KeyEnter)
	settle()
	tt.Frame()
	must(tt.Click("Directory path"))
	tt.Type("/w/docs")
	tt.Frame()
	if s.directories == nil || s.directories.addPath != "/w/docs" {
		t.Fatalf("typed path: %+v", s.directories)
	}
	tt.Key(0, ui.KeyEnter)
	settle()
	tt.Frame()
	must(tt.Click("Set primary: /w/docs"))
	settle()
	tt.Frame()
	src.mu.Lock()
	defer src.mu.Unlock()
	want := []string{"brief Ships v1.4", "add /w/docs", "primary /w/docs"}
	if len(src.calls) != 3 || src.calls[0] != want[0] || src.calls[1] != want[1] || src.calls[2] != want[2] {
		t.Fatalf("calls %q", src.calls)
	}
	if !tt.HasText("/w/docs") || !tt.HasText("Set primary: /w/release") {
		t.Errorf("texts %q", tt.Texts())
	}
}
