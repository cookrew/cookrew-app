package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// ON A PHONE THE PINNED ARTIFACTS ARE A SHEET THAT CLOSES (owner 12-10, S24: 「手机版pinned
// artifact处理不掉」): closed until its tab is tapped; its × closes it, and so does Back.
func TestAPhonesPinnedArtifactsAreASheetThatCloses(t *testing.T) {
	was := phoneOS
	phoneOS = true
	defer func() { phoneOS = was }()
	s, settle := p6Store(t, StopAgents)
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].Kind == "browser" || s.Workspace.Nodes[i].Kind == "note" {
			s.Workspace.Nodes[i].Pinned = true
			break
		}
	}
	if len(s.railCards()) == 0 {
		t.Skip("no pinned cards in the fixture")
	}
	tt := ui.NewTester(s.View, 390, 844)
	frame := func() { tt.Frame(); settle(); tt.Frame() }
	frame()
	if tt.HasText("PINNED ARTIFACTS") {
		t.Fatal("the pinned sheet is open before it was asked for")
	}
	tab, ok := tt.Find("Open the pinned artifacts")
	if !ok {
		t.Fatalf("no tab to open it: %q", tt.Texts())
	}
	tt.ClickAt(tab.X+tab.W/2, tab.Y+tab.H/2)
	frame()
	x, ok := tt.Find("Close the pinned artifacts")
	if !ok || !tt.HasText("PINNED ARTIFACTS") {
		t.Fatalf("the tab did not open the sheet: %q", tt.Texts())
	}
	if x.W < 28 {
		t.Fatalf("its × is %v wide, under a finger", x.W)
	}
	tt.Key(0, ui.KeyBack)
	frame()
	if tt.HasText("PINNED ARTIFACTS") {
		t.Fatal("Back left the sheet open")
	}
}

// ON A PHONE THE DOCK'S HANDLE IS A SMALL TAB, NOT THE WHOLE LEFT EDGE (owner 12-10: 「左侧的room
// 列表又容易误触」).
func TestAPhonesDockHandleIsATab(t *testing.T) {
	withDock(t)
	s, settle := p6Store(t, StopAgents)
	tt := ui.NewTester(s.View, 390, 844)
	tt.Frame()
	settle()
	tt.Frame()
	r, ok := tt.Find("Show the dock")
	if !ok {
		t.Fatalf("no dock handle: %q", tt.Texts())
	}
	if r.H > 100 {
		t.Fatalf("the handle is %v tall: the whole edge takes a touch", r.H)
	}
}
