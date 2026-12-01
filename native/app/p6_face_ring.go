package app

import (
	"fmt"
	"math"
	"sync"

	"github.com/egoist/mygo/ui"
)

// p6DashedRing is a CSS dashed border on a circle as Chrome draws it: the
// width floored to device pixels (1.5 is 1 on a ×1 screen), dashes twice the
// width long with as much between, as many as fit evenly round the middle of
// the stroke. MyGo's own dashed border lays a few long ones.
func p6DashedRing(p *ui.Painter, r ui.Rect, width float32, col ui.Color) {
	w := width
	if sc := p.Scale(); sc > 0 && w >= 1 {
		w = float32(math.Floor(float64(w*sc))) / sc
	}
	cx, cy := float64(r.X+r.W/2), float64(r.Y+r.H/2)
	rad := float64(min(r.W, r.H)/2 - w/2)
	circ := 2 * math.Pi * rad
	n := int(math.Max(4, math.Floor(circ/float64(4*w))))
	step := 2 * math.Pi / float64(n)
	dash := step / 2
	for i := 0; i < n; i++ {
		a0 := -math.Pi/2 + float64(i)*step
		const parts = 4
		pts := make([][2]float32, 0, parts+1)
		for j := 0; j <= parts; j++ {
			a := a0 + dash*float64(j)/parts
			pts = append(pts, [2]float32{float32(cx + rad*math.Cos(a)), float32(cy + rad*math.Sin(a))})
		}
		p.StrokePolyline(pts, w, col)
	}
}

var (
	p6VerbMu    sync.Mutex
	p6VerbCache = map[string]*ui.SVG{}
)

// p6VerbSVG is the folded face's verb (PromptFace.tsx · Plus, Arrow): a 16 box,
// round-capped strokes 2.6 wide, in the given ink.
func p6VerbSVG(arrow bool, col ui.Color) *ui.SVG {
	d := "M8 3v10M3 8h10"
	if arrow {
		d = "M3 8h10M9 4l4 4-4 4"
	}
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	key := d + hex
	p6VerbMu.Lock()
	defer p6VerbMu.Unlock()
	if g, ok := p6VerbCache[key]; ok {
		return g
	}
	g := ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><path d="` + d +
		`" fill="none" stroke="` + hex + `" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`))
	p6VerbCache[key] = g
	return g
}
