package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// A cable between two cards (CableEdge.tsx): a dashed quadratic with a slack
// sag, under the cards; hot (the selection's cables) in amber and thicker.
// The canvas that drew it is retired in the renderer too (App.tsx mounts no
// ReactFlow); the curve is kept here for whatever draws connections next.

// cablePath is the curve's control point: midway, sagging by a fifth of the run (at most 120).
func cablePath(sx, sy, tx, ty float64) (mx, my float64) {
	sag := math.Min(120, math.Hypot(tx-sx, ty-sy)*0.2)
	return (sx + tx) / 2, (sy+ty)/2 + sag
}

// cableEdge draws the cable from (sx, sy) to (tx, ty) in p.
func cableEdge(p *ui.Painter, sx, sy, tx, ty float64, hot bool) {
	mx, my := cablePath(sx, sy, tx, ty)
	col, width := ui.Hex("#2D2A20"), float32(2)
	if hot {
		col, width = ui.Hex("#D97706"), 3
	}
	// The quadratic, walked in dashes of 7 on, 7 off.
	const steps = 96
	at := func(t float64) (float64, float64) {
		u := 1 - t
		return u*u*sx + 2*u*t*mx + t*t*tx, u*u*sy + 2*u*t*my + t*t*ty
	}
	run, on := 0.0, true
	px, py := sx, sy
	for i := 1; i <= steps; i++ {
		x, y := at(float64(i) / steps)
		seg := math.Hypot(x-px, y-py)
		if on {
			p.Line(float32(px), float32(py), float32(x), float32(y), width, col)
		}
		if run += seg; run >= 7 {
			run, on = 0, !on
		}
		px, py = x, y
	}
}
