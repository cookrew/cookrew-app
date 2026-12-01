package zoom

import "math"

// CSS TIMING, AS CHROMIUM TIMES IT (gfx::CubicBezier). The renderer's motion
// that is not a path value is CSS: transitions and @keyframes with a timing
// function. These answer what such an animation shows at a time, so the
// native draw lands on the same frames the browser does.

// M15Bezier is a CSS cubic-bezier(x1, y1, x2, y2).
type M15Bezier struct{ X1, Y1, X2, Y2 float64 }

// The CSS keywords.
var (
	M15CSSEase      = M15Bezier{0.25, 0.1, 0.25, 1}
	M15CSSEaseIn    = M15Bezier{0.42, 0, 1, 1}
	M15CSSEaseOut   = M15Bezier{0, 0, 0.58, 1}
	M15CSSEaseInOut = M15Bezier{0.42, 0, 0.58, 1}
	M15CSSLinear    = M15Bezier{0, 0, 1, 1}
)

func (b M15Bezier) coef() (ax, bx, cx, ay, by, cy float64) {
	cx = 3 * b.X1
	bx = 3*(b.X2-b.X1) - cx
	ax = 1 - cx - bx
	cy = 3 * b.Y1
	by = 3*(b.Y2-b.Y1) - cy
	ay = 1 - cy - by
	return
}

// At is the eased progress at input progress x (0..1; outside it, the end
// tangents extend the curve as Chromium does).
func (b M15Bezier) At(x float64) float64 {
	if b.X1 == b.Y1 && b.X2 == b.Y2 {
		return x
	}
	ax, bx, cx, ay, by, cy := b.coef()
	sx := func(t float64) float64 { return ((ax*t+bx)*t + cx) * t }
	sy := func(t float64) float64 { return ((ay*t+by)*t + cy) * t }
	dx := func(t float64) float64 { return (3*ax*t+2*bx)*t + cx }
	if x < 0 {
		// The start tangent (gfx::CubicBezier · InitGradients).
		g := 0.0
		if b.X1 > 0 {
			g = b.Y1 / b.X1
		} else if b.Y1 == 0 && b.X2 > 0 {
			g = b.Y2 / b.X2
		} else if b.Y1 == 0 && b.Y2 == 0 {
			g = 1
		}
		return g * x
	}
	if x > 1 {
		g := 0.0
		if b.X2 < 1 {
			g = (b.Y2 - 1) / (b.X2 - 1)
		} else if b.Y2 == 1 && b.X1 < 1 {
			g = (b.Y1 - 1) / (b.X1 - 1)
		} else if b.Y2 == 1 && b.Y1 == 1 {
			g = 1
		}
		return 1 + g*(x-1)
	}
	// Newton from x, then bisection if it fails (gfx::CubicBezier · SolveCurveX).
	const eps = 1e-7
	t := x
	for i := 0; i < 8; i++ {
		e := sx(t) - x
		if math.Abs(e) < eps {
			return sy(t)
		}
		d := dx(t)
		if math.Abs(d) < 1e-6 {
			break
		}
		t -= e / d
	}
	lo, hi := 0.0, 1.0
	t = x
	for lo < hi {
		v := sx(t)
		if math.Abs(v-x) < eps {
			return sy(t)
		}
		if x > v {
			lo = t
		} else {
			hi = t
		}
		t = (hi-lo)/2 + lo
		if hi-lo < 1e-12 {
			break
		}
	}
	return sy(t)
}

// M15Frame is one keyframe: its offset (0..1) and its value.
type M15Frame struct{ At, V float64 }

// M15Keyframes is what an infinite or one-shot @keyframes animation shows at
// ms into it: the iteration's progress, the pair of keyframes round it, the
// timing function applied within that interval (CSS: per keyframe). A missing
// 0% or 100% takes the underlying value `rest`. once: fill forwards at the end.
func M15Keyframes(ms, duration float64, frames []M15Frame, timing M15Bezier, rest float64, once bool) float64 {
	p := ms / duration
	if once {
		p = math.Max(0, math.Min(1, p))
	} else {
		p -= math.Floor(p)
	}
	all := frames
	if len(all) == 0 || all[0].At > 0 {
		all = append([]M15Frame{{0, rest}}, all...)
	}
	if all[len(all)-1].At < 1 {
		all = append(all, M15Frame{1, rest})
	}
	for i := 0; i+1 < len(all); i++ {
		a, b := all[i], all[i+1]
		if p <= b.At || i+2 == len(all) {
			if b.At == a.At {
				return b.V
			}
			local := (p - a.At) / (b.At - a.At)
			return a.V + (b.V-a.V)*timing.At(local)
		}
	}
	return rest
}
