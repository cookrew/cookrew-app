package app

import (
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// P3's parity: the shell's sheets, teams, remote, watch, skins and console
// against the renderer. The references are parity/ref/p3-<name>.png, shot by
// parity/ref-p3.mjs from the reference fixture with the data each shot names
// in parity/ref-p3-shots.mjs — the same data these tests hand the Go side.
//
//	go test ./app -run P3Parity -v

// p3Store is the reference page's desk at a stop: the fixture's cast, the
// demo's workspaces, nothing open.
func p3Store(t *testing.T, stop Stop) *Store {
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: stop, src: parityDeskSource{}}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	return s
}

// p3Shot renders the store at the reference size and holds the crop — the
// part this port drew — to the budget.
func p3Shot(t *testing.T, name string, s *Store, crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	writePNG(t, filepath.Join(out, "p3-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p3-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p3.mjs %s", name, err, name)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	writePNG(t, filepath.Join(out, "p3-"+name+"-diff.png"), diff)
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p3-%s-diff.png",
			name, mean, budget, off*100, offBudget*100, name)
	}
}

// p3ShotOf is p3Shot for a part drawn on its own (a card's overlay, which
// stands inside a frame rather than the window).
func p3ShotOf(t *testing.T, name string, view func(c *ui.Context), crop image.Rectangle, budget, offBudget float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(view, 1180, 760, 1)
	got := ui.Render(view, 1180, 760, 1)
	writePNG(t, filepath.Join(out, "p3-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p3-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p3.mjs %s", name, err, name)
	}
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(crop)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	writePNG(t, filepath.Join(out, "p3-"+name+"-diff.png"), diff)
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if mean > budget || off > offBudget {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%)", name, mean, budget, off*100, offBudget*100)
	}
}

func p3JSON[T any](t *testing.T, raw string) T {
	t.Helper()
	var v T
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		t.Fatal(err)
	}
	return v
}
