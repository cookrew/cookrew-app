package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// + New workspace outside the wall: WorkspaceWallHost's solo sheet round the create form.
func TestP1ParityNewWorkspace(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.src = p1CreateSource{s.src.(p2DeskSource)}
	settle()
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	if err := view.Click("New workspace"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 20; i++ {
		time.Sleep(10 * time.Millisecond)
		settle()
		view.Frame()
	}
	if s.creating == nil {
		t.Fatalf("no create sheet")
	}
	p5Shot(t, "wsnew", s, 1180, 760, image.Rect(400, 274, 780, 486), 4.5, 0.06)
}

// p1CreateSource answers the create form as the demo bridge does (demo-api.ts ·
// checkWorkspace): no disk, every folder passes, ~ suggested; no templates.
type p1CreateSource struct{ p2DeskSource }

func (p1CreateSource) CheckWorkspace(context.Context, string, string) (source.WorkspaceCheck, error) {
	return source.WorkspaceCheck{OK: true, SuggestedDir: "~"}, nil
}
func (p1CreateSource) CreateWorkspace(context.Context, string, string, string) (json.RawMessage, error) {
	return json.RawMessage(`{}`), nil
}
func (p1CreateSource) WorkspaceTemplates(context.Context) ([]source.WorkspaceTemplate, error) {
	return nil, nil
}
