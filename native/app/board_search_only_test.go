package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Owner 12-08: 「BOARD仅保留搜索功能」. Every agent by state, the facets, the panes
// running without a card and the team save live on the TODO sheet now
// (note-site/page.html · Agents); the Board is its search box and what a
// query finds.
func TestTheBoardIsOnlyItsSearch(t *testing.T) {
	s := p7Board(t)
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	if !tt.HasText(boardSearchHint) {
		t.Fatalf("the Board at rest does not say what it finds and where the crew went: %q", tt.Texts())
	}
	for _, gone := range []string{"SELECT", "CLEAR", "SAVE TEAM", "QUIET"} {
		for _, text := range tt.Texts() {
			if strings.Contains(text, gone) {
				t.Errorf("the Board still shows %q (%q)", gone, text)
			}
		}
	}
	if strings.Contains(strings.Join(tt.Texts(), "\n"), "total") {
		t.Errorf("the Board at rest still counts the crew: %q", tt.Texts())
	}
	// A query finds agents, notes and browsers.
	s.board.query = "release"
	tt.Frame()
	if tt.HasText(boardSearchHint) || !tt.HasText("4 agents · 1 browser · 1 note") || !tt.HasText("Planner") {
		t.Fatalf("a query found nothing on the Board: %q", tt.Texts())
	}
}

// Owner 12-08: the TODO sheet draws its agents' cursors itself, as a shared doc
// does; Cookrew draws none of its own over the machine's sheet. Any other page
// keeps Cookrew's cursor, and so does a cloud copy of the sheet (it has no crew).
func TestCookrewDrawsNoCursorOverTheSheetThatDrawsItsOwn(t *testing.T) {
	for raw, want := range map[string]bool{
		"http://127.0.0.1:62456/d/cookrew-dev":            true,
		"http://localhost:5410/d/demo/":                   true,
		"http://127.0.0.1:62456/d/cookrew-dev/agents.txt": false,
		"http://127.0.0.1:62456/g/goat-team":              false,
		"https://note.cookrew.dev/d/cookrew-dev":          false,
		"https://example.com/d/x":                         false,
		"file:///tmp/d/x":                                 false,
	} {
		if got := pageDrawsCursors(raw); got != want {
			t.Errorf("%s: %v, want %v", raw, got, want)
		}
	}
	s := boardStore(t)
	s.Workspace.Nodes[len(s.Workspace.Nodes)-1].URL = "http://127.0.0.1:62456/d/cookrew-dev"
	s.applyUseSignal([]byte(signalJSON("quinn", "click", 300, 300, "")), time.Now())
	if len(s.use.cursors["c1"]) == 0 {
		t.Fatal("the signal was not kept")
	}
	img := ui.Render(func(c *ui.Context) { s.drawCursors(c, "c1", 0, 0, cursorPageW, cursorPageH) }, cursorPageW, cursorPageH, 1)
	if inkNear(img, cursorInk(s.use.cursors["c1"][0].Hue), 300*cursorPageW/1180, 300*cursorPageH/760, 6) {
		t.Fatal("Cookrew drew its cursor over the sheet that draws its own")
	}
}
