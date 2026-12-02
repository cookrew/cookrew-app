package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// ⌘W CLOSES THE TOPMOST THING, AND NEVER THE WINDOW (cmd_w.go · App.tsx's cmdWRef):
// a browser's tab, else the card over the whole window, else the agent's page,
// else the card, else nothing. Its own test, no frames: the order is the point.

func cmdWStore(t *testing.T) *Store {
	t.Helper()
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, update: func(func()) {}}
	s.Workspace = &Workspace{Name: "Release Room", Nodes: []Card{
		{ID: "note-1", Kind: "note", Name: "Plan"},
		{ID: "web-1", Kind: "browser", Tabs: []CardTab{{ID: "t1", URL: "https://a.test"}, {ID: "t2", URL: "https://b.test"}}, ActiveTabID: "t2"},
	}}
	return s
}

func TestCmdWOrder(t *testing.T) {
	s := cmdWStore(t)

	// Nothing open: nothing happens, and the window is left alone.
	if s.CmdW() {
		t.Fatal("⌘W did something with nothing open")
	}

	// The shelf's card closes first, and only it.
	s.card = "agent-1"
	if !s.CmdW() || s.card != "" {
		t.Fatalf("the card: %q", s.card)
	}

	// Then a card opened from the artifacts ("item").
	s.item = "note-1"
	if !s.CmdW() || s.item != "" {
		t.Fatalf("the item: %q", s.item)
	}

	// The agent's page over the whole window.
	s.full = "agent-1"
	if !s.CmdW() || s.full != "" {
		t.Fatalf("the full view: %q", s.full)
	}

	// The board, when it is the frontmost surface.
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Click("Search the board")
	tt.Frame()
	if s.board == nil {
		t.Fatal("the board did not open")
	}
	if !s.CmdW() || s.board != nil {
		t.Fatal("the board stayed")
	}

	// Nothing of the app's is open: still nothing (⌘Q quits, as in the renderer).
	if s.CmdW() {
		t.Fatal("⌘W did something with nothing open")
	}
}

// A browser over the whole window closes its tab while it has more than one,
// and the card once it has one (App.tsx: tabs.length > 1 → the active tab).
func TestCmdWBrowserTabs(t *testing.T) {
	s := cmdWStore(t)
	s.item, s.browser.full = "web-1", true
	if !s.CmdW() {
		t.Fatal("the tab did not close")
	}
	if s.item != "web-1" {
		t.Fatalf("the card closed with tabs left: %q", s.item)
	}
	// One tab left: the card itself goes.
	card := s.itemCard("web-1")
	card.Tabs = card.Tabs[:1]
	if !s.CmdW() || s.item != "" {
		t.Fatalf("the last tab's card: %q", s.item)
	}
}

// Inside another machine, ⌘W leaves it (MachineGuestView.tsx · remotePlace.leave).
func TestCmdWLeavesAnotherMachine(t *testing.T) {
	s := cmdWStore(t)
	s.p6.guest = &p6Guest{id: "m-1", name: "Studio", state: "open"}
	s.card = "agent-1"
	if !s.CmdW() {
		t.Fatal("⌘W did nothing inside another machine")
	}
	if s.p6.guest != nil {
		t.Fatal("the guest was not left")
	}
	// Leaving is a stop change (goStop), which clears the card of the machine
	// behind by design: not a second close, but the stop's own state.
}
