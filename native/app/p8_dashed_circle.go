package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// p8DashedCircle is a dashed outline or border round a fully round box as Blink paints it
// (BoxBorderPainter · DrawDashedDottedBoxSideFromPath, StrokeData · SetupPaintDashPathEffect):
// one closed circle down the middle of the line, w wide, dashes 3w long (2w gaps below a
// width of 3), the gap stretched or shrunk so a whole number of dashes go round
// (SelectBestDashGap), the pattern from where Skia starts an oval, its left, clockwise, with
// that point in the middle of a gap (fitted on two shots: the phase dash+gap/2 is best in both).
// A width of 1.5 is painted 1 at ×1, as borders are; the circle is down the middle of that 1.
func p8DashedCircle(p *ui.Painter, cx, cy, rad, w float32, col ui.Color) {
	dash, gap := 3*w, 2*w
	if w >= 3 {
		dash, gap = 2*w, w
	}
	gap = blinkDashGap(2*math.Pi*float64(rad), float64(dash), float64(gap), true)
	const k = 0.5522847498 // a quarter circle as one cubic
	q := rad * k
	path := new(ui.Path).Cap(ui.ButtCap).MoveTo(cx-rad, cy).
		CubeTo(cx-rad, cy-q, cx-q, cy-rad, cx, cy-rad).
		CubeTo(cx+q, cy-rad, cx+rad, cy-q, cx+rad, cy).
		CubeTo(cx+rad, cy+q, cx+q, cy+rad, cx, cy+rad).
		CubeTo(cx-q, cy+rad, cx-rad, cy+q, cx-rad, cy).Close().
		Dash(dash+gap/2, dash, gap)
	p.StrokePath(path, w, col)
}

// blinkDashGap is StrokeData · SelectBestDashGap: the gap, of the two whole numbers of
// dashes either side of the length, nearest the gap asked for.
func blinkDashGap(length, dash, gap float64, closed bool) float32 {
	minDashes := math.Floor((length + gap) / (dash + gap))
	maxDashes := minDashes + 1
	minGaps, maxGaps := minDashes-1, maxDashes-1
	if closed {
		minGaps, maxGaps = minDashes, maxDashes
	}
	minGap := (length - minDashes*dash) / minGaps
	maxGap := (length - maxDashes*dash) / maxGaps
	if maxGap <= 0 || math.Abs(minGap-gap) < math.Abs(maxGap-gap) {
		return float32(minGap)
	}
	return float32(maxGap)
}
