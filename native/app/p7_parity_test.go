package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"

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

func TestP7ParityBoard(t *testing.T) {
	p7Shot(t, "board", p7Board(t), p7Pop, 4.5, .06)
	p7Shot(t, "board", p7Board(t), p7Box, 4.5, .06)
}
