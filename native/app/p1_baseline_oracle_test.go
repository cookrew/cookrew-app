package app

import (
	"encoding/json"
	"image"
	"os"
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

// P1 (P1_LINES=1): one 12/16.8 paragraph wrapped over ten lines, beside Chrome's
// own picture (parity/oracle/p1-lines.mjs). MyGo advances 16.8 a line as Chrome
// does — the rows differ only in which line takes the 0.8, and the last line lands
// on the same row — so FixedLineHeight must not be rounded to 17.
func TestP1LinesProbe(t *testing.T) {
	if os.Getenv("P1_LINES") == "" {
		t.Skip("P1_LINES=1")
	}
	RegisterFonts()
	view := ui.NewTester(func(c *ui.Context) {
		ui.Box(c).Absolute().Left(0).Top(0).Size(1180, 760).Background(ui.RGB(255, 255, 255)).Children(func() {
			ui.Box(c).Absolute().Left(60).Top(40).Width(60).Children(func() {
				p1BodyLift(ui.Text(c, "HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH").Font(Sans).FontSize(12).FixedLineHeight(16.8).TextColor(ui.RGB(0, 0, 0)).Wrap().Width(60), 12, 16.8)
			})
		})
	}, 1180, 760)
	for i := 0; i < 3; i++ {
		view.Frame()
		time.Sleep(40 * time.Millisecond)
	}
	got := view.Image()
	writePNG(t, filepath.Join("..", "parity", "out", "p1-lines.png"), got)
	ref, err := readPNG(filepath.Join("..", "parity", "out", "p1-lines-chrome.png"))
	if err != nil {
		t.Skipf("Chrome's rows: %v (parity/oracle/p1-lines.mjs)", err)
	}
	rows := func(img image.Image) []int {
		var out []int
		in := false
		for y := 30; y < 760; y++ {
			n := 0
			for x := 55; x < 130; x++ {
				r, _, _, _ := img.At(x, y).RGBA()
				if 255-int64(r>>8) > 40 {
					n++
				}
			}
			if n > 3 && !in {
				out = append(out, y)
				in = true
			} else if n <= 3 {
				in = false
			}
		}
		return out
	}
	gr, rr := rows(got), rows(ref)
	if len(gr) < 8 || len(gr) != len(rr) {
		t.Fatalf("lines: MyGo %v, Chrome %v", gr, rr)
	}
	// Each line within a pixel, and the last on the same row: 16.8 a line in both.
	for i := range gr {
		if d := gr[i] - rr[i]; d < -1 || d > 1 {
			t.Errorf("line %d: MyGo %d, Chrome %d", i+1, gr[i], rr[i])
		}
	}
	if gr[len(gr)-1] != rr[len(rr)-1] {
		t.Errorf("the last line: MyGo %d, Chrome %d (a line height rounded to 17 would drift)", gr[len(gr)-1], rr[len(rr)-1])
	}
	t.Logf("%d lines: %v vs Chrome %v", len(gr), gr, rr)
}
