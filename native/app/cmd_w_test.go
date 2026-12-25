package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ⌘W CLOSES THE TOPMOST THING, AND NEVER THE WINDOW (cmd_w.go · App.tsx's cmdWRef):
// a browser's tab, else the artifact in full screen, else the artifact's card, else
// the agent's page, else the shelf's card, else nothing. Its own test, no frames: the
// order is the point.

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

	// An artifact's card beside the agent's page (owner 12-25: the two stand together): the
	// card first, then the agent, one press each.
	s.full, s.item = "agent-1", "note-1"
	if !s.CmdW() || s.item != "" || s.full != "agent-1" {
		t.Fatalf("the card beside the agent: item %q, full %q", s.item, s.full)
	}
	if !s.CmdW() || s.full != "" {
		t.Fatalf("the agent after its card: %q", s.full)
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

// The pane's own pinned card was not opened by the person (artifact_pane.go): ⌘W on its full
// screen leaves full screen, and nothing else goes.
func TestCmdWLeavesThePinnedCardsFullScreenOnly(t *testing.T) {
	s := cmdWStore(t)
	s.full = "agent-1"
	s.browser.id, s.browser.full = "note-1", true
	if !s.CmdW() || s.browser.full {
		t.Fatal("⌘W did not leave full screen")
	}
	if s.full != "agent-1" {
		t.Fatalf("the agent's page went with the pinned card's full screen: %q", s.full)
	}
}

// THE SAME ORDER INSIDE ANOTHER MACHINE AND INSIDE A ROOM'S SANDBOX (owner 12-25: every check
// covers the three: this Mac's own agents, another machine's, a sandbox's). What stands open
// there closes first; ⌘W on an artifact in another machine used to leave the whole machine,
// and in a room it closed what this Mac had open behind the room.
func TestCmdWClosesWhatIsOpenInsideTheMachineShown(t *testing.T) {
	t.Run("another machine", func(t *testing.T) {
		s, st := cmdWStore(t), cmdWStore(t)
		st.dockHost = s
		s.p6.guest = &p6Guest{id: "m-1", name: "Studio", state: "open", st: st}
		st.full, st.item = "agent-1", "web-1"
		st.browser.id, st.browser.full = "web-1", true
		steps := []struct {
			what string
			ok   func() bool
		}{
			{"the page's tab", func() bool { return len(st.itemCard("web-1").Tabs) == 1 && st.browser.full }},
			{"full screen and its card", func() bool { return !st.browser.full && st.item == "" && st.full == "agent-1" }},
			{"the agent's page", func() bool { return st.full == "" }},
		}
		for _, step := range steps {
			if !s.CmdW() || !step.ok() || s.p6.guest == nil {
				t.Fatalf("%s: item %q, full %q, full screen %v, inside %v", step.what, st.item, st.full, st.browser.full, s.p6.guest != nil)
			}
		}
		// Nothing open in it any more: the machine itself.
		if !s.CmdW() || s.p6.guest != nil {
			t.Fatal("⌘W did not leave the machine once nothing was open in it")
		}
	})
	t.Run("a room's sandbox", func(t *testing.T) {
		s, st := cmdWStore(t), cmdWStore(t)
		st.dockHost = s
		s.p6.roomApp = &p6RoomApp{deviceID: "sbx-1", state: "open", st: st}
		s.p7MemberPlaceOpen(source.RoomRow{DeviceID: "sbx-1", Owner: "someone", Workspace: "Release Room"})
		s.item = "note-1" // what this Mac had open before the room: behind it, not ⌘W's
		st.full, st.item = "agent-1", "note-1"
		if !s.CmdW() || st.item != "" || st.full != "agent-1" {
			t.Fatalf("the room's card: item %q, full %q", st.item, st.full)
		}
		if !s.CmdW() || st.full != "" {
			t.Fatalf("the room's agent: %q", st.full)
		}
		if s.CmdW() {
			t.Fatal("⌘W did something with nothing open in the room")
		}
		if s.item != "note-1" || s.p7MemberPlace() == nil {
			t.Fatalf("⌘W reached behind the room, or left it: item %q, room %v", s.item, s.p7MemberPlace() != nil)
		}
	})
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
