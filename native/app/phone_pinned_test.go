package app

import (
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// ON A PHONE THE PINNED ARTIFACT OPENS AS ITS CARD, WHICH CLOSES (owner 12-10, S24: a phone's
// pinned artifact could not be put away; 12-25: one card, no pinned sheet of its own): closed
// until the bar's button is tapped; the button opens it as the sheet every artifact opens as,
// and Back closes it.
func TestAPhonesPinnedArtifactIsItsCardThatCloses(t *testing.T) {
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
	pinned := s.paneDefault()
	if pinned == "" {
		t.Skip("no pinned cards in the fixture")
	}
	title := s.titleOfItem(pinned)
	tt := ui.NewTester(s.View, 390, 844)
	frame := func() { tt.Frame(); settle(); tt.Frame() }
	frame()
	if s.item != "" || s.pane.shown != "" {
		t.Fatalf("a card stands before it was asked for: item %q, shown %q", s.item, s.pane.shown)
	}
	tab, ok := tt.Find("Open " + title + ", pinned")
	if !ok {
		t.Fatalf("no button to open it: %q", tt.Texts())
	}
	if bottom := tab.Y + tab.H; bottom > s.headH() {
		t.Fatalf("the Pinned button ends at %v, below the bar (%v): it floats over the feed", bottom, s.headH())
	}
	tt.ClickAt(tab.X+tab.W/2, tab.Y+tab.H/2)
	frame()
	if s.item != pinned {
		t.Fatalf("the button did not open the pinned artifact: item %q, want %q", s.item, pinned)
	}
	if _, ok := tt.Find("Remove " + title); !ok {
		t.Fatalf("its card is not drawn: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyBack)
	frame()
	if s.item != "" {
		t.Fatal("Back left the card open")
	}
}

// A PHONE HAS NOTHING FLOATING AT ITS EDGES (owner 12-17, S24: 「这三块…改UX友好」): the dock's
// left-edge tab is gone (the bar's device step opens the dock), and the pinned artifacts'
// button sits in the bar, not over the feed's first reply.
func TestAPhoneHasNoEdgeHandles(t *testing.T) {
	withDock(t)
	s, settle := p6Store(t, StopAgents)
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].Kind == "browser" || s.Workspace.Nodes[i].Kind == "note" {
			s.Workspace.Nodes[i].Pinned = true
			break
		}
	}
	tt := ui.NewTester(s.View, 390, 844)
	tt.Frame()
	settle()
	tt.Frame()
	if dir := os.Getenv("CHAT_SHOT"); dir != "" {
		if f, err := os.Create(filepath.Join(dir, "phone-no-edge-handles.png")); err == nil {
			png.Encode(f, tt.Image())
			f.Close()
		}
	}
	if _, ok := tt.Find("Show the dock"); ok {
		t.Fatal("the dock still has a tab at the phone's edge")
	}
	if pinned := s.paneDefault(); pinned != "" {
		pins, ok := tt.Find("Open " + s.titleOfItem(pinned) + ", pinned")
		if !ok {
			t.Fatalf("no Pinned button: %q", tt.Texts())
		}
		if bottom := pins.Y + pins.H; bottom > s.headH() {
			t.Fatalf("the Pinned button ends at %v, below the bar (%v): it floats over the feed", bottom, s.headH())
		}
	}
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !s.adock.open {
		t.Fatal("the bar's device step did not open the dock")
	}
}

// NO COLUMN PICKER AT THE AGENTS STOP (owner 12-17, S24: 「⊞ 2 3 4 5 ⤢ 这个可以去掉了吧」): the crew
// grid it laid out is gone; on a phone and on a desk, with an agent in full or not.
func TestNoColumnPickerAtTheAgentsStop(t *testing.T) {
	for _, size := range [][2]int{{390, 844}, {1400, 900}} {
		s, settle := p2Store(t) // a source with the screen picker: the bar drew before
		tt := ui.NewTester(s.View, size[0], size[1])
		tt.Frame()
		settle()
		tt.Frame()
		check := func(where string) {
			// The picker's faces are the texts 3, 4, 5 one after another.
			texts := tt.Texts()
			for i := 0; i+2 < len(texts); i++ {
				if texts[i] == "3" && texts[i+1] == "4" && texts[i+2] == "5" {
					t.Fatalf("%v %s: the column picker is drawn: %q", size, where, texts)
				}
			}
		}
		check("chat page")
		if ws := s.openWorkspace(); ws != nil && len(ws.Agents) > 0 {
			s.openFull(ws.Agents[0].ID)
			s.fullMax = true
			tt.Frame()
			settle()
			tt.Frame()
			check("agent in full")
		}
	}
}
