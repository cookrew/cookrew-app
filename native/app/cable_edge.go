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

// cableEdge draws the cable from (sx, sy) to (tx, ty) in p: one quadratic,
// dashed 7 on 7 off from its start, each dash round at its ends
// (stroke-linecap: round), 2 wide in the line's ink, or 3 in amber when hot.
func cableEdge(p *ui.Painter, sx, sy, tx, ty float64, hot bool) {
	mx, my := cablePath(sx, sy, tx, ty)
	col, width := ui.Hex("#2D2A20"), float32(2)
	if hot {
		col, width = ui.Hex("#D97706"), 3
	}
	var path ui.Path
	path.MoveTo(float32(sx), float32(sy)).QuadTo(float32(mx), float32(my), float32(tx), float32(ty)).
		Cap(ui.RoundCap).Dash(0, 7, 7)
	p.StrokePath(&path, width, col)
}
