package zoom

import "math"

// THE ZOOM PATH (zoom-path.ts). One value v, in one of two directions, says
// where the view is; everything drawn follows from it, so motion is
// reversible mid-way and never a timer.
//
//	agents:   devices −2 · device −1 · (group 0, passed through) · crew 1 · card 2 · full 3
//	items:    devices −2 · device −1 · thumbs 0 · full 1

// M15Dir is zoom-path.ts · ZoomDir.
type M15Dir string

const (
	M15Agents M15Dir = "agents"
	M15Items  M15Dir = "items"
)

// M15Clamp01, M15Ease, M15Lerp and M15Ramp are zoom-path.ts's clamp01, ease, lerp, ramp.
func M15Clamp01(v float64) float64    { return math.Max(0, math.Min(1, v)) }
func M15Ease(t float64) float64       { return t * t * (3 - 2*t) }
func M15Lerp(a, b, t float64) float64 { return a + (b-a)*t }
func M15Ramp(v, a, b float64) float64 { return M15Clamp01((v - a) / (b - a)) }

// M15Derived is zoom-path.ts · Derived: zoom z, pivot P (0 agents, 1 items), item zoom I.
type M15Derived struct{ Z, P, I float64 }

// M15Derive is zoom-path.ts · derive.
func M15Derive(dir M15Dir, v float64) M15Derived {
	if dir == M15Agents || v <= -1 {
		return M15Derived{Z: v}
	}
	if v <= 0 {
		return M15Derived{Z: M15Lerp(-1, 0, M15Ease(M15Ramp(v, -1, -0.35))), P: M15Ramp(v, -0.55, 0)}
	}
	return M15Derived{Z: 0, P: 1, I: v}
}

// M15AgentClick is zoom-path.ts · AgentClick: kind set|switch|refocus-full|jump-card.
type M15AgentClick struct {
	Kind string
	V    float64
}

// M15ItemClick is zoom-path.ts · ItemClick: kind set|jump-full|item-full|none.
type M15ItemClick struct {
	Kind string
	Dir  M15Dir
	V    float64
}
