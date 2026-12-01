package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// p4Frame is the scaled frame text is being set in, while one is: Chrome lays a
// transformed card's text out in the card's own pixels (snapping each baseline
// there) and scales the result, so a line lands on the card's grid — whole
// local pixels times the scale from the card's corner — not on the window's.
// Set by whoever builds such a frame, for its build (the UI builds on one
// goroutine); off, the window's grid stands.
var p4Frame struct {
	on   bool
	y, s float32
}

// p4OnGrid is y moved to where Chrome's snapping would take it, phase being
// where in a pixel the snap falls.
func p4OnGrid(y, phase float32) float32 {
	if p4Frame.on && p4Frame.s > 0 {
		local := (y-p4Frame.y)/p4Frame.s + phase
		return p4Frame.y + p4Frame.s*(float32(math.Round(float64(local)))-phase)
	}
	return float32(math.Round(float64(y+phase))) - phase
}

// p4GridLinesPhase is where a line's top snaps, as a fraction of a pixel of the
// grid it is set on (p4Frame's, or the window's): fitted to the renderer's
// waiting menu at 1.4 (p4-remotewait.png: 0.1–0.15 all land the six lines of
// its three rows where Chrome's do; the bands either side put one a pixel off).
var p4GridLinesPhase = float32(0.125)

// p4GridLines is a wrapping text set as Chrome sets it at a fractional line
// height: the text lays out as itself (unseen, so the row keeps the size and
// breaks the renderer's flex gives it), and each of its lines is drawn on its
// own, snapped on the window's pixel grid where Chrome snaps its baseline —
// not at i·lh from a text whose own top MyGo has snapped, which puts some
// lines a pixel over and some a pixel under. lift moves them all up.
func p4GridLines(c *ui.Context, text string, sp ui.Span, lh, lift float32) ui.Element {
	var shown, box ui.Element
	box = ui.Box(c).Children(func() {
		shown = ui.Text(c, text).Font(sp.Font).FontSize(sp.Size).LineHeight(lh / sp.Size).Opacity(0)
		if sp.Weight != 0 {
			shown.FontWeight(sp.Weight)
		}
	})
	r := shown.LayoutBounds()
	at := box.LayoutBounds()
	if r.W <= 0 {
		c.Invalidate()
		return box
	}
	lines := p4WrapLines(c, text, sp, r.W+0.5)
	box.Children(func() {
		for i, line := range lines {
			y := at.Y + lh*float32(i)
			top := p4OnGrid(y, p4GridLinesPhase) - at.Y - lift
			t := ui.Text(c, line).Font(sp.Font).FontSize(sp.Size).TextColor(sp.Color).NoWrap().Height(lh).
				Absolute().Left(0).Top(top)
			if sp.Weight != 0 {
				t.FontWeight(sp.Weight)
			}
		}
	})
	return box
}

// p4SnapPhase and p4SnapLift are p4Snap's for the mono key and hint in a
// menu's rows at a card's scale (the same shot: flat within 0.1 of the mean
// from 0 to 0.25; one pixel up for JetBrains Mono's line box in MyGo).
var (
	p4SnapPhase = float32(0.125)
	p4SnapLift  = float32(1)
)

// p4Snap moves el so that its top plus phase falls on a whole window pixel,
// lift above that — Chrome's baseline rounding for a line of text whose box
// stands at a fraction (its last frame's layout: the first frame draws it
// unmoved and asks for another).
func p4Snap(c *ui.Context, el ui.Element, phase, lift float32) ui.Element {
	r := el.LayoutBounds()
	if r.W <= 0 {
		c.Invalidate()
		return el
	}
	return el.Translate(0, p4OnGrid(r.Y, phase)-r.Y-lift)
}
