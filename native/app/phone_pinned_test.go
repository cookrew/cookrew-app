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
	// Its pin is in the chat page's tab bar (owner 12-17, L254), not a tab over the chat.
	var tab ui.Rect
	ok := false
	for _, n := range tt.AccessAll() {
		if len(n.Name) > 18 && n.Name[:18] == "Pinned artifacts, " {
			tab, ok = n.Bounds, true
		}
	}
	if !ok {
		t.Fatalf("no pin to open it: %q", tt.Texts())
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

// ON A PHONE'S CHAT PAGE NOTHING STANDS AT THE LEFT EDGE (owner 12-10: 「左侧的room列表又容易误触」;
// 12-17 L254: the handle lay over the chat): the header's room chip opens the dock.
func TestAPhonesDockOpensFromTheHeader(t *testing.T) {
	withDock(t)
	s, settle := p6Store(t, StopAgents)
	tt := ui.NewTester(s.View, 390, 844)
	tt.Frame()
	settle()
	tt.Frame()
	if _, ok := tt.Find("Show the dock"); ok {
		t.Fatal("a handle still stands over the phone's chat")
	}
	if err := tt.Click(s.openWorkspace().Name); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !s.adock.open {
		t.Fatal("the header's room chip did not open the dock")
	}
}
