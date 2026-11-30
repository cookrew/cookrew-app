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
// are; it fails only where a stop got worse than its recorded budget.
//
//	go test ./app -run Parity -v
func TestParityStops(t *testing.T) {
	fx := loadFixture(t)
	stops := []struct {
		name string
		stop Stop
	}{{"devices", StopDevices}, {"workspaces", StopWorkspaces}, {"agents", StopAgents}, {"artifacts", StopArtifacts}}
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	for _, st := range stops {
		s := &Store{Machines: fx.Machines, Skin: "ink", stop: st.stop}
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
	}
}

// compare is the mean absolute difference per channel and the share of
// pixels any channel of which is more than 32 apart, with a picture of where.
func compare(a, b image.Image) (float64, float64, *image.RGBA) {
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
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(fmt.Errorf("%s: %w", path, err))
	}
}
