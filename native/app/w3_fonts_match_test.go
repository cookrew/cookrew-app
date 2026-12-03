//go:build !js

package app

import (
	"image"
	"image/color"
	"math"
	"testing"

	"github.com/egoist/mygo/ui"
)

// w3Ink draws text in family on white and returns its ink: the pixels' darkness
// (0 white … 255 black), cropped to their box.
func w3Ink(text, family string) *image.Gray {
	img := ui.Render(func(c *ui.Context) {
		RegisterFonts()
		ui.Box(c).Fill().Background(ui.RGB(255, 255, 255)).Children(func() {
			ui.Text(c, text).Font(family).FontSize(32).TextColor(ui.RGB(0, 0, 0)).NoWrap().Absolute().Left(16).Top(16)
		})
	}, 480, 120, 1)
	b := img.Bounds()
	box := image.Rectangle{}
	dark := image.NewGray(b)
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			d := 255 - color.GrayModel.Convert(img.At(x, y)).(color.Gray).Y
			dark.SetGray(x, y, color.Gray{Y: d})
			if d > 8 {
				box = box.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	return dark.SubImage(box).(*image.Gray)
}

// w3InkDiff is how far two inks are apart: the mean darkness difference over
// the larger of their boxes, both laid from their top-left corner.
func w3InkDiff(a, b *image.Gray) float64 {
	w := max(a.Bounds().Dx(), b.Bounds().Dx())
	h := max(a.Bounds().Dy(), b.Bounds().Dy())
	if w == 0 || h == 0 {
		return math.Inf(1)
	}
	at := func(g *image.Gray, x, y int) float64 {
		r := g.Bounds()
		if x >= r.Dx() || y >= r.Dy() {
			return 0
		}
		return float64(g.GrayAt(r.Min.X+x, r.Min.Y+y).Y)
	}
	sum := 0.0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			sum += math.Abs(at(a, x, y) - at(b, x, y))
		}
	}
	return sum / float64(w*h)
}

// w3CheckFace fails unless text in stack is drawn in want: want's ink is
// nearly the stack's, and no candidate is as near unless it draws the same ink
// as want (it fell back to want's face itself) — a tie between faces that
// differ never passes.
func w3CheckFace(t w3Reporter, text, stack, want string, candidates []string) {
	t.Helper()
	drawn, ref := w3Ink(text, stack), w3Ink(text, want)
	best := w3InkDiff(drawn, ref)
	if best > 2 {
		t.Errorf("%q in %q is %.2f from %s: another face drew it", text, stack, best, want)
	}
	for _, face := range candidates {
		if face == want {
			continue
		}
		ink := w3Ink(text, face)
		if d := w3InkDiff(drawn, ink); d <= best && w3InkDiff(ink, ref) > 0.5 {
			t.Errorf("%q in %q is as near %s (%.2f) as %s (%.2f): not drawn in %s", text, stack, face, d, want, best, want)
		}
	}
}

// w3Installed reports whether every face is the app's or the system's.
func w3Installed(faces ...string) bool {
	have := map[string]bool{}
	for _, f := range ui.FontFamilies() {
		have[f.Name] = true
	}
	for _, f := range faces {
		if !have[f] {
			return false
		}
	}
	return true
}

// w3Reporter is what w3CheckFace reports to: a test, or a probe of it.
type w3Reporter interface {
	Helper()
	Errorf(format string, args ...any)
}

// w3Probe only records whether it failed.
type w3Probe struct{ failed bool }

func (p *w3Probe) Helper()               {}
func (p *w3Probe) Errorf(string, ...any) { p.failed = true }

// The comparison itself, on the faces a Mac has: Latin in Sans is Inter's, in
// Mono JetBrains Mono's, and a face that did not draw the text is caught.
func TestW3CheckFaceFindsTheFaceDrawn(t *testing.T) {
	if !w3Installed("Helvetica", "Times New Roman", "Menlo") {
		t.Skip("not a Mac's faces")
	}
	w3CheckFace(t, "Hello, world", Sans, "Inter", []string{"Helvetica", "Times New Roman"})
	w3CheckFace(t, "func main()", Mono, "JetBrains Mono", []string{"Menlo", "Courier"})
	probe := &w3Probe{}
	w3CheckFace(probe, "Hello, world", Sans, "Times New Roman", []string{"Inter", "Helvetica"})
	if !probe.failed {
		t.Error("w3CheckFace passed a face that did not draw the text")
	}
}
