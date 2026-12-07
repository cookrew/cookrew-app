package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P7's parity: the app's composition root and the board (RosterPanel and the
// team bits under it) against the renderer. The references are
// parity/ref/p7-<name>.png, shot by parity/ref-p7.mjs from the reference
// fixture with the steps parity/ref-p7-shots.mjs names.
//
//	go test ./app -run P7Parity -v

// p7Board is the reference page at the workspaces stop with the board dropped
// under the header's box ('/').
func p7Board(t *testing.T) *Store {
	s := p3Store(t, StopWorkspaces)
	// The page's loaded workspace, and its clock: the fixture was written a
	// minute after the turns' last update (the second workspace's id is that moment).
	s.List.ActiveID = "demo-ws"
	now := p7Now
	p7Now = func() int64 { return 1796031256500 }
	t.Cleanup(func() { p7Now = now })
	s.openBoard()
	return s
}

// p7Shot renders the store at the reference size and holds the crop to the budget.
func p7Shot(t *testing.T, name string, s *Store, crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	writePNG(t, filepath.Join(out, "p7-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p7-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p7.mjs %s", name, err, name)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	writePNG(t, filepath.Join(out, "p7-"+name+"-diff.png"), diff)
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p7-%s-diff.png",
			name, mean, budget, off*100, offBudget*100, name)
	}
}

// The popover: from under the header to its foot (BoardSearch.tsx · DROP_PX).
var p7Pop = image.Rect(608, 55, 1168, 603)

// The box on the bar, open (BoardSearch.tsx · .cr-board-search.open).
var p7Box = image.Rect(800, 6, 1130, 42)

// p7DeskTeams is the reference desk with a team bridge: the edit bar's acts are live.
type p7DeskTeams struct {
	parityDeskSource
	source.Teams
}

// p7Selecting is the board in SELECT with Planner ticked (ref-p7-shots.mjs · select).
func p7Selecting(t *testing.T) *Store {
	s := p7Board(t)
	s.src = p7DeskTeams{}
	s.board.pick.editing = true
	s.board.pick.toggle("rr-planner")
	return s
}

func TestP7ParityBoardSelect(t *testing.T) {
	p7Shot(t, "board-select", p7Selecting(t), p7Pop, 4.5, .06)
	// The edit bar on its own (.roster-edit-bar, under a list cut 52 shorter).
	p7Shot(t, "board-select", p7Selecting(t), image.Rect(621, 553, 1155, 589), 4.5, .06)
}

// SAVE TEAM: TeamSaveBar under the edit bar.
func TestP7ParityBoardSave(t *testing.T) {
	s := p7Selecting(t)
	s.board.p7.save = &teamSave{ids: []string{"rr-planner"}}
	p7Shot(t, "board-save", s, p7Pop, 4.5, .06)
	// The edit bar and TeamSaveBar on their own.
	p7Shot(t, "board-save", s, image.Rect(621, 501, 1155, 537), 4.5, .06)
	p7Shot(t, "board-save", s, image.Rect(621, 547, 1155, 589), 4.5, .06)
}

// The board searched for "release" (BoardSearch's query): kinds, heads, rows.
func TestP7ParityBoardSearch(t *testing.T) {
	s := p7Board(t)
	s.board.query = "release"
	p7Shot(t, "board-search", s, p7Pop, 4.5, .06)
	// The kind chips and the first head on their own.
	p7Shot(t, "board-search", s, image.Rect(621, 129, 1155, 190), 4.5, .06)
}

// "new": the box offers New workspace over the board (board-actions.ts).
func TestP7ParityBoardAction(t *testing.T) {
	s := p7Board(t)
	s.board.query = "new"
	p7Shot(t, "board-action", s, image.Rect(608, 55, 1168, 190), 4.5, .06)
	p7Shot(t, "board-action", s, image.Rect(608, 55, 1168, 100), 4.5, .06) // the actions alone
}

// The element rows' hits: a note by its body (MatchLine), a browser by its address (its sites).
func TestP7ParityBoardHits(t *testing.T) {
	for _, c := range []struct{ name, query string }{{"board-note-hit", "ship"}, {"board-site-hit", "notes.example"}} {
		s := p7Board(t)
		s.board.query = c.query
		p7Shot(t, c.name, s, p7Pop, 4.5, .06)
		p7Shot(t, c.name, s, image.Rect(621, 190, 1155, 290), 4.5, .06) // the row alone
	}
}

func TestP7ParityBoard(t *testing.T) {
	p7Shot(t, "board", p7Board(t), p7Pop, 4.5, .06)
	p7Shot(t, "board", p7Board(t), p7Box, 4.5, .06)
}
