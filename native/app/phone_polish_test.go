package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-17 (L260: 「手机端完全还达不到专业app水准」): what the phone's screens showed that a
// professional app does not.
func TestPhonePolish(t *testing.T) {
	s, _, _ := chatFullWorld(t, 390)
	tt := ui.NewTester(s.View, 390, 844)
	tt.SetPreferences(ui.Preferences{TextScale: 1})
	settle := func() {
		for i := 0; i < 30; i++ {
			tt.Frame()
			tt.Advance(16 * time.Millisecond)
		}
	}
	settle()
	texts := strings.Join(tt.Texts(), "\n")
	// Your own words carry no "You" and no face on a phone.
	if strings.Contains(texts, "\nYou\n") {
		t.Errorf("a phone's own prompt still says You: %q", tt.Texts())
	}
	// The box's words fit it.
	for _, n := range tt.AccessAll() {
		if n.Placeholder == forNew {
			t.Errorf("a phone's box says the desk's %q, cut", forNew)
		}
	}
	// An agent in full: no pager dots under the box's tray.
	a := s.openWorkspace().Agents[0]
	s.openFull(a.ID)
	s.openPrompt()
	settle()
	if !s.pr.trayUp {
		t.Skip("the tray is not up for this agent")
	}
	if _, ok := tt.Find("Previous"); ok {
		t.Error("the pager's arrows stand on a phone")
	}
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, "pip-") || n.Name == a.Name && n.Bounds.H == 24 && n.Bounds.Y > 700 {
			t.Errorf("a pager pip stands under the tray: %+v", n)
		}
	}
	// Opening is a pushed page on a phone: mid-way, the page has not yet reached its place.
	s.openFull("")
	settle()
	s.openFull(a.ID)
	tt.Frame()
	tt.Advance(40 * time.Millisecond)
	mid, ok := tt.Find("Remove " + a.Name) // a phone's head keeps its ×
	settle()
	end, _ := tt.Find("Remove " + a.Name)
	if !ok {
		t.Fatalf("no head × on the phone's full view: %q", tt.Texts())
	}
	if mid.X <= end.X {
		t.Errorf("the full view did not slide in: mid %v, settled %v", mid.X, end.X)
	}
}
