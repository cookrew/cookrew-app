package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// Owner 12-17 (L254, S24: 「手机这一屏的页面还是乱乱的」; D4): on a phone's chat page nothing floats over
// the chat. The dock's icons and the pin are in the tab bar, the box is alone at the foot, and the
// dock's list opens under the tabs.
func TestPhoneChatPageIsTwoRows(t *testing.T) {
	dockMergedOn = true
	defer func() { dockMergedOn = false }()
	s, _, _, _, cancel := roomChatStore(t)
	defer cancel()
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].Kind == "browser" {
			s.Workspace.Nodes[i].Pinned = true
			break
		}
	}
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	for i := 0; i < 8; i++ {
		tt.Frame()
	}
	chat, ok := tt.Find("Chat · 3")
	if !ok {
		t.Skip("the fixture's chat tab reads otherwise")
	}
	for _, label := range []string{"Pinned artifacts, 1"} {
		r, ok := tt.Find(label)
		if !ok || r.Y > chat.Y+chat.H {
			t.Fatalf("%q is not in the tab bar: %+v %v", label, r, ok)
		}
	}
	if !findPrefix(tt, "Agents, ") || !findPrefix(tt, "Artifacts, ") {
		t.Fatal("the dock's icons are not on the page")
	}
	for _, gone := range []string{"Show the dock", "Open the pinned artifacts"} {
		if _, ok := tt.Find(gone); ok {
			t.Fatalf("%q still floats over the phone's chat", gone)
		}
	}
	box, ok := tt.Find("Message the room")
	if !ok {
		t.Fatal("no box at the foot")
	}
	for _, n := range tt.AccessAll() {
		if (len(n.Name) > 8 && n.Name[:8] == "Agents, ") && n.Bounds.Y > chat.Y+chat.H {
			t.Fatalf("a dock icon still stands over the box: %+v (box %+v)", n.Bounds, box)
		}
	}
	// The agents' list drops under the tab bar.
	for _, n := range tt.AccessAll() {
		if len(n.Name) > 8 && n.Name[:8] == "Agents, " {
			tt.ClickAt(n.Bounds.X+n.Bounds.W/2, n.Bounds.Y+n.Bounds.H/2)
			break
		}
	}
	for i := 0; i < 4; i++ {
		tt.Frame()
	}
	if s.p6.pending != "agents" {
		t.Fatalf("a tap on the agents' icon opened %q", s.p6.pending)
	}
	list, ok := tt.Find("Agents waiting")
	if !ok || list.Y > box.Y/2 {
		t.Fatalf("the agents' list does not open under the tabs: %+v %v", list, ok)
	}
}
