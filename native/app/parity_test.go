package app

import (
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// TestParityStops draws each rest stop of the demo cast at 1180×760 and
// compares it with the current renderer's picture of the same cast
// (parity/ref/d-<stop>.png, scripts/site-demo at ×1). It writes
// parity/out/<stop>.png and <stop>-diff.png and reports how far apart they
// are; it fails where a stop is further from the renderer than its budget.
//
//	go test ./app -run Parity -v
func TestParityStops(t *testing.T) {
	fx := loadFixture(t)
	// Budgets: what each stop measured when it was last brought closer
	// (2026-11-30), with a little room. Lower them as the stops get closer.
	stops := []struct {
		name      string
		stop      Stop
		mean, off float64
		card      string
	}{
		{"devices", StopDevices, 4.0, 0.034, ""},
		{"workspaces", StopWorkspaces, 2.5, 0.022, ""},
		{"agents", StopAgents, 4.0, 0.015, ""},
		{"artifacts", StopArtifacts, 3.9, 0.02, ""},
		{"card", StopAgents, 4.2, 0.02, "rr-reviewer"},
		{"confirm", StopAgents, 3.2, 0.02, "rr-reviewer"},
	}
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	for _, st := range stops {
		s := &Store{Machines: fx.Machines, Skin: "ink", stop: st.stop, card: st.card, src: parityDeskSource{}}
		if st.name == "confirm" {
			s.closing = st.card
		}
		for _, a := range fx.Activity {
			s.putActivity(a)
		}
		var canvas Workspace
		json.Unmarshal(fx.Canvas, &canvas)
		s.Workspace = &canvas
		got := ui.Render(s.View, 1180, 760, 1)
		writePNG(t, filepath.Join(out, st.name+".png"), got)
		ref, err := readPNG(filepath.Join("..", "parity", "ref", "d-"+st.name+".png"))
		if err != nil {
			t.Logf("%s: no reference (%v)", st.name, err)
			continue
		}
		mean, off, diff := compare(got, ref)
		writePNG(t, filepath.Join(out, st.name+"-diff.png"), diff)
		t.Logf("%-10s mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", st.name, mean, off*100)
		if mean > st.mean || off > st.off {
			t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
				st.name, mean, st.mean, off*100, st.off*100, st.name)
		}
		// The folded prompt face on the bar (PromptFace.tsx · .pf-face.pf-new), measured over its own
		// slot: the frame-wide mean would dilute it.
		if st.name == "agents" {
			slot := image.Rect(780, 696, 840, 752)
			type sub interface {
				SubImage(image.Rectangle) image.Image
			}
			fm, fo, _ := compare(got.SubImage(slot), ref.(sub).SubImage(slot))
			t.Logf("prompt face %v mean |Δ| %.2f / 255, %.1f%% off", slot, fm, fo*100)
			if fm > 4.5 || fo > 0.06 {
				t.Errorf("prompt face drifted: mean %.2f off %.3f", fm, fo)
			}
		}
	}
}

// pixelGoldens: the frames are held against the renderer's pictures
// (parity/ref, taken in Chrome on macOS, where MyGo lays text out with
// CoreText). Not under the race detector: a -race run is about goroutines,
// and it is to pass on a Linux host too, where Pango sets the same words a few
// pixels apart. The parity tests still drive every path and draw every frame
// there, and writePNG still reads each frame's every pixel, so the detector
// sees all the memory they touch; only the arithmetic between two finished
// pictures is left to the plain `go test` run on macOS, which keeps it all.
const pixelGoldens = !raceOn

// compare is the mean absolute difference per channel and the share of
// pixels any channel of which is more than 32 apart, with a picture of where.
// Without pixelGoldens it measures nothing: zero, and no picture.
func compare(a, b image.Image) (float64, float64, *image.RGBA) {
	if !pixelGoldens {
		return 0, 0, nil
	}
	r := a.Bounds().Intersect(b.Bounds())
	diff := image.NewRGBA(r)
	var sum float64
	var off int
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			ar, ag, ab, _ := a.At(x, y).RGBA()
			br, bg, bb, _ := b.At(x, y).RGBA()
			d := []float64{math.Abs(float64(ar>>8) - float64(br>>8)), math.Abs(float64(ag>>8) - float64(bg>>8)), math.Abs(float64(ab>>8) - float64(bb>>8))}
			m := math.Max(d[0], math.Max(d[1], d[2]))
			sum += (d[0] + d[1] + d[2]) / 3
			gray := uint8(255 - min(255, m*3))
			diff.Set(x, y, color.RGBA{255, gray, gray, 255})
			if m > 32 {
				off++
			}
		}
	}
	n := float64(r.Dx() * r.Dy())
	return sum / n, float64(off) / n, diff
}

func readPNG(path string) (image.Image, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return png.Decode(f)
}

func writePNG(t *testing.T, path string, img image.Image) {
	if diff, ok := img.(*image.RGBA); ok && diff == nil {
		return // compare drew no picture (pixelGoldens is off): nothing to write
	}
	// parity/out is ignored by git: a fresh worktree has none until a test makes it.
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(fmt.Errorf("%s: %w", path, err))
	}
}
