package app

import (
	"encoding/json"
	"image"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

type p1BaselineCase struct {
	Size float32 `json:"size"`
	LH   float32 `json:"lh"`
}

func p1BaselineCases(t *testing.T) []p1BaselineCase {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "parity", "p1-baseline-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var out []p1BaselineCase
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// p1InkTop is the first row of a case's band holding ink, and the ink's weighted
// centroid — sub-pixel, so a half-pixel shift shows.
func p1InkTop(img image.Image, y0, y1, x0, x1 int) (top int, centroid float64) {
	top, mass := -1, 0.0
	sum := 0.0
	for y := y0; y < y1; y++ {
		var row float64
		n := 0
		for x := x0; x < x1; x++ {
			r, g, b, _ := img.At(x, y).RGBA()
			d := 255 - float64(r>>8+g>>8+b>>8)/3
			if d > 4 {
				row += d
			}
			if d > 40 {
				n++
			}
		}
		if n > 3 && top < 0 {
			top = y
		}
		sum += row * float64(y)
		mass += row
	}
	if mass > 0 {
		centroid = sum / mass
	}
	return top, centroid
}

// The 12px body text — and the sizes around it — on Chrome's row, not one below
// (P1). Chrome's picture: parity/oracle/p1-baseline.mjs; MyGo's: the same cases
// through p1BodyLift. Both sides are scanned, so the test is pixels against
// pixels, not a formula against a formula.
func TestP1BodyBaselineOracle(t *testing.T) {
	if os.Getenv("P1_BASELINE") == "" {
		t.Skip("P1_BASELINE=1 (needs the reference fixture and a headless Chrome; see parity/oracle/p1-baseline.mjs)")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("no node")
	}
	cases := p1BaselineCases(t)
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	chrome := filepath.Join(out, "p1-baseline-chrome.png")
	os.Remove(chrome)
	cmd := exec.Command("node", "../parity/oracle/p1-baseline.mjs")
	cmd.Stdout, cmd.Stderr = nil, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("shooting Chrome's rows: %v", err)
	}
	ref, err := readPNG(chrome)
	if err != nil {
		t.Fatal(err)
	}
	RegisterFonts()
	view := ui.NewTester(func(c *ui.Context) {
		ui.Box(c).Absolute().Left(0).Top(0).Size(1180, 1560).Background(ui.RGB(255, 255, 255)).Children(func() {
			for i, tc := range cases {
				size, lh := tc.Size, tc.LH
				ui.Box(c).Absolute().Left(60 + float32(i%2)*560).Top(float32(40 + i/2*140)).Width(520).Children(func() {
					p1Body(c, "HHHHHHHH", size, lh, ui.RGB(0, 0, 0), 520)
				})
			}
		})
	}, 1180, 1560)
	for i := 0; i < 3; i++ {
		view.Frame()
		time.Sleep(40 * time.Millisecond)
	}
	got := view.Image()
	writePNG(t, filepath.Join(out, "p1-baseline-go.png"), got)
	fails := 0
	for i, tc := range cases {
		x0 := 60 + (i%2)*560
		y0, y1 := 40+i/2*140-12, 40+i/2*140+int(tc.LH)+20
		gt, gc := p1InkTop(got, y0, y1, x0, x0+520)
		rt, rc := p1InkTop(ref, y0, y1, x0, x0+520)
		if gt != rt || math.Abs(gc-rc) > 0.15 {
			fails++
			t.Errorf("size %v lh %v: MyGo's ink starts at %d (centroid %.2f), Chrome's at %d (%.2f)", tc.Size, tc.LH, gt, gc, rt, rc)
		}
	}
	if fails == 0 {
		t.Logf("%d cases: every row on Chrome's, ink centroid within 0.15px", len(cases))
	}
	_ = png.Encode
}
