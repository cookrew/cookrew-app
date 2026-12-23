package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE PAGE STAYS INSIDE A PHONE'S BARS (owner 12-09, S24: the dock half under the gesture
// bar on every page of a machine). The root pads itself by the insets; the page must be laid
// out in what is left, so the dock's bottom stands clear of the gesture bar.
func TestThePageStaysInsideAPhonesBars(t *testing.T) {
	const w, h, top, bottom = 390, 844, 37, 24
	s, settle := p6Store(t, StopAgents)
	tt := ui.NewTester(s.View, w, h)
	tt.SetInsets(top, 0, bottom, 0)
	tt.Frame()
	settle()
	tt.Frame()
	r, ok := tt.Find("Zoom out")
	if !ok {
		t.Fatalf("no dock: %q", tt.Texts())
	}
	if r.Y+r.H > h-bottom+0.5 {
		t.Fatalf("the dock's way back ends at %.1f, under the %d-high gesture bar (window %d)", r.Y+r.H, bottom, h)
	}
	if r.Y+r.H < h-bottom-80 {
		t.Fatalf("the dock ends at %.1f, far above the gesture bar at %d", r.Y+r.H, h-bottom)
	}
}

// THE WORKSPACES HEADING KEEPS CLEAR OF THE TOOLS (owner 12-09, S24 384 wide: the screen button
// sat on "8 WORKSPACES" under a long machine name).
func TestTheWorkspacesHeadingClearsTheTools(t *testing.T) {
	const w, h = 384, 820
	s, settle := p6Store(t, StopWorkspaces)
	m := s.localMachine()
	if m == nil || m.Snapshot == nil {
		t.Fatal("no machine in the fixture")
	}
	m.Snapshot.Machine.Name = "MacBook Pro · TenonWorkspace-4651"
	tt := ui.NewTester(s.View, w, h)
	tt.Frame()
	settle()
	tt.Frame()
	for _, said := range tt.Texts() {
		if len(said) > 10 && said[len(said)-10:] == "WORKSPACES" || said == "1 WORKSPACE" {
			r, _ := tt.Find(said)
			if r.X+r.W > w-12-44-8+0.5 {
				t.Fatalf("%q ends at %.1f, under the tools from %d", said, r.X+r.W, w-12-44)
			}
			return
		}
	}
	t.Fatalf("no workspace count: %q", tt.Texts())
}
