package app

import "github.com/egoist/mygo/ui"

// p4RingPath is a rounded rect's inset ring — box-shadow: inset 0 0 0 w — as
// one path: the outer rect and the inner one, opposite rules, so EvenOdd
// leaves the hole. A path keeps the fractions a fill's snapped rect drops, so
// at a card scale like 1.4 the line lands where Chrome's does: one strong
// pixel with its neighbours faint, not two whole ones.
func p4RingPath(x, y, w, h, radius, width float32) *ui.Path {
	p := new(ui.Path)
	p4RoundRect(p, x, y, w, h, radius)
	iw, ih := w-2*width, h-2*width
	ir := radius - width
	if ir < 0 {
		ir = 0
	}
	if iw > 0 && ih > 0 {
		p4RoundRect(p, x+width, y+width, iw, ih, ir)
	}
	return p.FillRule(ui.EvenOdd)
}

// p4RoundRect adds a rounded rect to p, clockwise from its top left, its
// corners quarter circles (Bézier at the circle's constant).
func p4RoundRect(p *ui.Path, x, y, w, h, r float32) *ui.Path {
	const k = 0.5522847498
	if r > w/2 {
		r = w / 2
	}
	if r > h/2 {
		r = h / 2
	}
	if r < 0 {
		r = 0
	}
	c := r * k
	p.MoveTo(x+r, y).
		LineTo(x+w-r, y).
		CubeTo(x+w-r+c, y, x+w, y+r-c, x+w, y+r).
		LineTo(x+w, y+h-r).
		CubeTo(x+w, y+h-r+c, x+w-r+c, y+h, x+w-r, y+h).
		LineTo(x+r, y+h).
		CubeTo(x+r-c, y+h, x, y+h-r+c, x, y+h-r).
		LineTo(x, y+r).
		CubeTo(x, y+r-c, x+r-c, y, x+r, y).
		Close()
	return p
}

// p4Ring paints el's inset ring in col, width deep, rounded by radius; dy
// drops it, where MyGo's own layout leaves the ring above Chrome's.
func p4Ring(el ui.Element, radius, width, dy float32, col ui.Color) ui.Element {
	return el.Draw(func(p *ui.Painter, r ui.Rect) {
		p.FillPath(p4RingPath(r.X, r.Y+dy, r.W, r.H-dy, radius, width), col)
	})
}

// p4RingBelow is the ring of a row inside a card drawn at a scale: Chrome's
// inset shadow sits a shade under its box's top edge (and a path's edge is
// antialiased on both sides where a fill's is not), so the line is drawn a
// little below and a little thinner than the CSS width, which is where its
// pixels fall.
func p4RingBelow(el ui.Element, radius, width float32, col ui.Color) ui.Element {
	return p4Ring(el, radius, width*0.8, width*0.34, col)
}
