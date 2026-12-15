package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE ARTIFACTS PAGE IS GONE, ITS BUTTON STAYS (owner 12-15: 「artifacts页面去掉，
// 按钮不去」). The Shelf says what the page said; the bar's ARTIFACTS group is its door.

func TestTheArtifactsPageDrawsTheAgentsPage(t *testing.T) {
	s, settle := p6Store(t, StopArtifacts)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	settle()
	tt.Frame()
	if tt.HasText("note: release-checklist") || tt.HasText("browser: Release notes") {
		t.Fatalf("the artifacts page still draws its thumbs: %q", tt.Texts())
	}
	if !tt.HasText("Planner, needs you") {
		t.Fatalf("the Agents page is not under the old stop: %q", tt.Texts())
	}
	writePNG(t, "../parity/out/artifacts-stop-agents.png", tt.Image())
}

func TestTheArtifactsButtonLeadsToTheAgentsPage(t *testing.T) {
	s, settle := p6Store(t, StopWorkspaces)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	settle()
	tt.Frame()
	if err := tt.Click("artifacts"); err != nil {
		t.Fatalf("no artifacts button: %v", err)
	}
	tt.Frame()
	if s.stop != StopAgents {
		t.Fatalf("the artifacts button went to %v, not the Agents page", s.stop)
	}
}

func TestAPhonesArtifactsButtonOpensTheShelf(t *testing.T) {
	s, tt := phoneCrew(t, StopAgents)
	s.chatForce = true
	s.shell.chatTour = "done"
	tt.Frame()
	pill, ok := tt.AccessByRole(ui.RoleGroup, "artifacts")
	if !ok {
		t.Fatalf("no artifacts button in the phone bar: %q", tt.Texts())
	}
	tapAt(tt, ui.Rect{X: pill.Bounds.X + 3, Y: pill.Bounds.Y + pill.Bounds.H/2})
	if s.stop != StopAgents || s.chatSheet != "shelf" {
		t.Fatalf("the artifacts button: stop %v, station %q; want the Agents page's Shelf", s.stop, s.chatSheet)
	}
	tt.Frame()
	writePNG(t, "../parity/out/phone-artifacts-button-shelf.png", tt.Image())
}
