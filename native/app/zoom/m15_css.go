package zoom

import "math"

// THE RENDERER'S CSS MOTION, AS NUMBERS (zoom.css, workspace-wall.css). Each
// is what the stylesheet says; parity/oracle/motion-css.mjs reads the same
// rules out of the stylesheets and has Chrome answer what they show at a time.

// An avatar waiting blinks its red ring and its glyph (zoom.css · ink-blink:
// 1.2s ease-in-out infinite, 50% at 0.2).
func M15InkBlink(ms float64) float64 {
	return M15Keyframes(ms, 1200, []M15Frame{{0.5, 0.2}}, M15CSSEaseInOut, 1, false)
}

// M15InkLapBezier is ink-lap's timing (zoom.css: 1.8s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite).
var M15InkLapBezier = M15Bezier{0.45, 0.05, 0.55, 0.95}

// An avatar working turns its ring once every 1.8 s (zoom.css · ink-lap), in degrees.
func M15InkLap(ms float64) float64 {
	return M15Keyframes(ms, 1800, []M15Frame{{1, 360}}, M15InkLapBezier, 0, false)
}

// The beads of a parked agent turn every 9 s, linear (zoom.css · .ink-beads), in degrees.
func M15InkBeads(ms float64) float64 {
	return M15Keyframes(ms, 9000, []M15Frame{{1, 360}}, M15CSSLinear, 0, false)
}

// A monitoring agent's watch dot breathes (zoom.css · ink-watch: 2s ease-in-out, 50% at 0.35).
func M15InkWatch(ms float64) float64 {
	return M15Keyframes(ms, 2000, []M15Frame{{0.5, 0.35}}, M15CSSEaseInOut, 1, false)
}

// The waiting dot's halo (zoom.css · zv-halo: 2.4s ease-out; 0% scale 1 at
// 0.45, 70% and on scale 2.6 at 0): its scale and opacity.
func M15Halo(ms float64) (scale, opacity float64) {
	scale = M15Keyframes(ms, 2400, []M15Frame{{0, 1}, {0.7, 2.6}, {1, 2.6}}, M15CSSEaseOut, 1, false)
	opacity = M15Keyframes(ms, 2400, []M15Frame{{0, 0.45}, {0.7, 0}, {1, 0}}, M15CSSEaseOut, 1, false)
	return
}

// A card popping in under the face that opened it (zoom.css · zv-shelf-card-in:
// 150ms ease-out both, from opacity 0, translateY(−6px), scale 0.96·s): its
// opacity, its drop in px and the factor on its scale, ms after it mounted.
func M15CardIn(ms float64) (opacity, dy, k float64) {
	e := M15CSSEaseOut.At(math.Max(0, math.Min(1, ms/150)))
	return e, -6 * (1 - e), 0.96 + 0.04*e
}

// M15CardInMS is how long the card's arrival runs.
const M15CardInMS = 150

// The wall's screens move between their places (workspace-wall.css ·
// .cr-wsw-screen: transform 300ms cubic-bezier(0.22, 0.72, 0.24, 1), opacity
// 240ms ease), and the landing screen flies onto the stage on the same curve.
var M15WallBezier = M15Bezier{0.22, 0.72, 0.24, 1}

const (
	M15WallMoveMS = 300
	M15WallFadeMS = 240
)

// M15WallMove is how far a screen's move is, ms into it.
func M15WallMove(ms float64) float64 {
	return M15WallBezier.At(math.Max(0, math.Min(1, ms/M15WallMoveMS)))
}

// M15WallFade is how far a screen's fade is, ms into it.
func M15WallFade(ms float64) float64 {
	return M15CSSEase.At(math.Max(0, math.Min(1, ms/M15WallFadeMS)))
}
