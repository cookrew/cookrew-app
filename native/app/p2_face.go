package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// p2DashedRing is a dashed circle as Chrome draws `border: w dashed` on a
// round box: many short dashes, about as long as their gaps, evened out so
// a whole number of them goes round (MyGo's BorderDashed draws ten long ones).
// d is the box's size; the stroke runs w/2 inside its edge.
func p2DashedRing(c *ui.Context, d, w float32, col ui.Color) ui.Element {
	return ui.Box(c).Size(d, d).PassThrough().Draw(func(p *ui.Painter, r ui.Rect) {
		if _, square := squareFaces(); square {
			// POI: a new agent's outline is a dashed square, no arcs (owner 12-07).
			in := w / 3
			x0, y0, x1, y1 := r.X+in, r.Y+in, r.X+r.W-in, r.Y+r.H-in
			dash := 2 * w
			path := new(ui.Path).Cap(ui.ButtCap).MoveTo(x0, y0).LineTo(x1, y0).LineTo(x1, y1).LineTo(x0, y1).Close().Dash(0, dash, dash)
			p.StrokePath(path, w*2/3, col)
			return
		}
		// Measured on the reference: 20 dashes round the 30 disc, about half of each period ink,
		// a third thinner than the border and centred where its outer edge keeps it (14.5 out).
		cx, cy, rad := r.X+r.W/2, r.Y+r.H/2, r.W/2-w/3
		circ := 2 * math.Pi * float64(rad)
		n := math.Max(4, math.Round(circ/(3*float64(w)))) // a period of 3w
		period := float32(circ / n)
		const k = 0.5522847498 // a quarter circle as one cubic
		q := rad * k
		path := new(ui.Path).Cap(ui.ButtCap).MoveTo(cx+rad, cy).
			CubeTo(cx+rad, cy+q, cx+q, cy+rad, cx, cy+rad).
			CubeTo(cx-q, cy+rad, cx-rad, cy+q, cx-rad, cy).
			CubeTo(cx-rad, cy-q, cx-q, cy-rad, cx, cy-rad).
			CubeTo(cx+q, cy-rad, cx+rad, cy-q, cx+rad, cy).Close().
			Dash(period/3, period/2, period/2)
		p.StrokePath(path, w*2/3, col)
	})
}

// p2Verb is the folded face's verb (prompt-face.css · .pf-verb): a 16 gold disc
// in a 2px ring of the card, its 9px mark stroked 2.6 round — ＋ for a new
// agent, → for one in the box.
func p2Verb(c *ui.Context, k Ink, arrow bool) ui.Element {
	verb := "+" // what it reads as, for the tests and the accessibility tree, as the glyph did
	if arrow {
		verb = "→"
	}
	return ui.Box(c).Size(16, 16).Radius(k.R(8)).Background(k.Gold).Shadow(0, 0, 0, 2, k.shadow(k.Card)).PassThrough().Label(verb).
		Draw(func(p *ui.Painter, r ui.Rect) {
			s := float32(9) / 16   // the 16 viewBox into 9px
			ox, oy := r.X+4, r.Y+4 // place-items: center puts it at 3.5; Chrome lands the svg on the pixel
			at := func(x, y float32) (float32, float32) { return ox + x*s, oy + y*s }
			path := new(ui.Path).Cap(ui.RoundCap).Join(ui.RoundJoin)
			if arrow {
				path.MoveTo(at(3, 8)).LineTo(at(13, 8)).MoveTo(at(9, 4)).LineTo(at(13, 8)).LineTo(at(9, 12))
			} else {
				path.MoveTo(at(8, 3)).LineTo(at(8, 13)).MoveTo(at(3, 8)).LineTo(at(13, 8))
			}
			p.StrokePath(path, 2.6*s, k.OnGold)
		})
}
