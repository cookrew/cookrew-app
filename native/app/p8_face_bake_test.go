package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// p8EdgeEnergy is the sum of squared steps between neighbours across a face: how crisp it is.
func p8EdgeEnergy(img *image.RGBA, x0, y0, n int) float64 {
	var e float64
	for y := y0; y < y0+n; y++ {
		for x := x0; x < x0+n; x++ {
			for ch := 0; ch < 3; ch++ {
				d := float64(img.Pix[img.PixOffset(x+1, y)+ch]) - float64(img.Pix[img.PixOffset(x, y)+ch])
				e += d * d
			}
		}
	}
	return e
}

// A face drawn at half a pixel: moved as a bitmap it loses over half its edges (the soft face
// P7 measured); baked (p8BakedSVG) its vectors are rasterized there and keep them. And it is
// where it should be: its ink's centre half a pixel right of the face at a whole pixel.
func TestBakedFaceKeepsItsEdges(t *testing.T) {
	f := FaceOf("nb-triage", "claude", "done", false, "regular")
	paper := ui.RGB(251, 248, 241)
	draw := func(body func(c *ui.Context)) *image.RGBA {
		return ui.Render(func(c *ui.Context) { ui.Box(c).Fill().Background(paper).Children(func() { body(c) }) }, 44, 44, 1)
	}
	whole := draw(func(c *ui.Context) { At(ui.Image(c, f.SVG).Size(22, 22), 10, 10) })
	moved := draw(func(c *ui.Context) { At(ui.Image(c, f.SVG).Size(22, 22).Translate(0.5, 0), 10, 10) })
	baked := draw(func(c *ui.Context) { At(ui.Image(c, p8BakedSVG(f, f.Markup, 22, 0.5, 0)).Size(24, 24), 9, 9) })
	e0, em, eb := p8EdgeEnergy(whole, 9, 9, 24), p8EdgeEnergy(moved, 9, 9, 24), p8EdgeEnergy(baked, 9, 9, 24)
	t.Logf("edge energy: whole %.0f, moved as a bitmap %.0f, baked %.0f", e0/1000, em/1000, eb/1000)
	if em > 0.6*e0 {
		t.Fatalf("a bitmap moved half a pixel kept its edges (%.0f of %.0f): the premise is gone", em, e0)
	}
	if eb < 0.8*e0 {
		t.Errorf("the baked face lost its edges: %.0f of %.0f", eb, e0)
	}
	centre := func(img *image.RGBA) float64 {
		var sx, sw float64
		for y := 9; y < 34; y++ {
			for x := 8; x < 36; x++ {
				w := 251 - float64(img.Pix[img.PixOffset(x, y)+1])
				if w > 0 {
					sx, sw = sx+w*(float64(x)+0.5), sw+w
				}
			}
		}
		return sx / sw
	}
	if d := centre(baked) - centre(whole); d < 0.4 || d > 0.6 {
		t.Errorf("the baked face is %.2f px right of the whole one, not 0.5", d)
	}
}
