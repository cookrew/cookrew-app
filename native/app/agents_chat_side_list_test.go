package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// sideRows are the rows the frame holds in the side column (the Bench's or the Shelf's, by
// the start of their names), with where each stands. The feed's own chips are left out.
func sideRows(tt *ui.Tester, prefix string, right float32) map[string]ui.Rect {
	rows := map[string]ui.Rect{}
	for _, n := range tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) && n.Bounds.X+n.Bounds.W <= right {
			rows[n.Name] = n.Bounds
		}
	}
	return rows
}

// The Bench and the Shelf build the rows in view, not every agent and artifact of the
// workspace; the rows out of view come as the list is scrolled, and take a press.
func TestSideListsBuildTheRowsInView(t *testing.T) {
	s := chatFeedStore()
	s.shell.chatTour = "done"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	tt.Frame()
	ws := s.openWorkspace()
	shelf := s.shelfOf(ws, s.chatStations(ws))
	if len(shelf) != 60 {
		t.Fatalf("the fixture's shelf holds %d artifacts, want 60", len(shelf))
	}
	right := s.chatSideWidth(1180) + 1
	first, last := "Open artifact: "+shelf[0].t.Title, "Open artifact: "+shelf[len(shelf)-1].t.Title
	rows := sideRows(tt, "Open artifact: ", right)
	top, ok := rows[first]
	if !ok {
		t.Fatalf("the Shelf's first row is not drawn: %v", rows)
	}
	if _, ok := rows[last]; ok {
		t.Fatal("the Shelf's last row was built while out of view")
	}
	if n := len(rows); n > 20 {
		t.Fatalf("%d of the Shelf's 60 rows were built", n)
	}
	if n := len(sideRows(tt, "Open Agent ", right)); n == 0 || n > 20 {
		t.Fatalf("%d of the Bench's 60 rows were built", n)
	}
	tt.Scroll(top.X+top.W/2, top.Y+top.H/2, 0, 100000)
	tt.Frame()
	rows = sideRows(tt, "Open artifact: ", right)
	end, ok := rows[last]
	if !ok {
		t.Fatalf("the Shelf's last row is not drawn at its end: %v", rows)
	}
	if _, ok := rows[first]; ok {
		t.Fatal("the Shelf's first row was still built at its end")
	}
	tt.ClickAt(end.X+20, end.Y+end.H/2)
	tt.Frame()
	if s.item != shelf[len(shelf)-1].t.ID {
		t.Fatalf("a press on the last row opened %q, want %q", s.item, shelf[len(shelf)-1].t.ID)
	}
}
