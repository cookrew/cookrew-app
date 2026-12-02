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

// M15Range is zoom-path.ts · RANGE.
func M15Range(dir M15Dir) (lo, hi float64) {
	if dir == M15Items {
		return -2, 1
	}
	return -2, 3
}

// M15Stops is zoom-path.ts · STOPS.
func M15Stops(dir M15Dir) []float64 {
	if dir == M15Items {
		return []float64{-2, -1, 0, 1}
	}
	return []float64{-2, -1, 1, 2, 3}
}

// M15BarStops is zoom-path.ts · BAR_STOPS.
func M15BarStops(dir M15Dir) []float64 {
	if dir == M15Items {
		return []float64{-2, -1, 0}
	}
	return []float64{-2, -1, 1}
}

// M15Passage is zoom-path.ts · PASSAGE: the stretch the zoom never rests in.
func M15Passage(dir M15Dir) (a, b float64) {
	if dir == M15Items {
		return -1, 0
	}
	return -1, 1
}

// M15Clamp01, M15Ease, M15Lerp and M15Ramp are zoom-path.ts's clamp01, ease, lerp, ramp.
func M15Clamp01(v float64) float64    { return math.Max(0, math.Min(1, v)) }
func M15Ease(t float64) float64       { return t * t * (3 - 2*t) }
func M15Lerp(a, b, t float64) float64 { return a + (b-a)*t }
func M15Ramp(v, a, b float64) float64 { return M15Clamp01((v - a) / (b - a)) }

// M15ClampTo is zoom-path.ts · clampTo.
func M15ClampTo(dir M15Dir, v float64) float64 {
	lo, hi := M15Range(dir)
	return math.Max(lo, math.Min(hi, v))
}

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

// nearestOf is the reduce both nearestStop and barStop use: the first of equals wins.
func m15NearestOf(stops []float64, v float64) float64 {
	a := stops[0]
	for _, b := range stops[1:] {
		if math.Abs(b-v) < math.Abs(a-v) {
			a = b
		}
	}
	return a
}

// M15NearestStop is zoom-path.ts · nearestStop.
func M15NearestStop(dir M15Dir, v float64) float64 { return m15NearestOf(M15Stops(dir), v) }

// M15BarStop is zoom-path.ts · barStop.
func M15BarStop(dir M15Dir, v float64) float64 {
	stops := M15BarStops(dir)
	if deepest := stops[len(stops)-1]; v >= deepest {
		return deepest
	}
	return m15NearestOf(stops, v)
}

// M15BarSide is zoom-path.ts · barSide: "" for none.
func M15BarSide(dir M15Dir, v float64) M15Dir {
	stops := M15BarStops(dir)
	if M15BarStop(dir, v) == stops[len(stops)-1] {
		return dir
	}
	return ""
}

// M15NewAtStop is zoom-path.ts · newAtStop: "device", "workspace" or "".
func M15NewAtStop(dir M15Dir, v float64, full bool) string {
	if full {
		return ""
	}
	s := M15BarStops(dir)
	switch {
	case math.Abs(v-s[0]) < 0.25:
		return "device"
	case math.Abs(v-s[1]) < 0.25:
		return "workspace"
	}
	return ""
}

// M15StepOut is zoom-path.ts · stepOut.
func M15StepOut(dir M15Dir, v float64) float64 {
	best, any := 0.0, false
	for _, s := range M15Stops(dir) {
		if s < v-0.001 && (!any || s > best) {
			best, any = s, true
		}
	}
	if !any {
		return v
	}
	return best
}

// M15Settle is zoom-path.ts · settle.
func M15Settle(dir M15Dir, v float64) float64 {
	a, b := M15Passage(dir)
	if v > a+0.001 && v < b-0.001 {
		if v-a < b-v {
			return a
		}
		return b
	}
	return v
}

// M15PopsCard is zoom-path.ts · popsCard.
func M15PopsCard(dir M15Dir, v float64, inFull bool) bool {
	if inFull {
		return false
	}
	if dir == M15Items {
		return math.Abs(v) < 0.5
	}
	return math.Abs(v-1) < 0.1
}

// M15AgentClick is zoom-path.ts · AgentClick: kind set|switch|refocus-full|jump-card.
type M15AgentClick struct {
	Kind string
	V    float64
}

// M15AgentClickAt is zoom-path.ts · agentClick.
func M15AgentClickAt(dir M15Dir, v float64, isFocus bool) M15AgentClick {
	switch {
	case dir == M15Items && v > -0.05:
		return M15AgentClick{Kind: "jump-card"}
	case v < -1.05:
		return M15AgentClick{Kind: "set", V: -1}
	case v < 0.5:
		return M15AgentClick{Kind: "set", V: 1}
	case isFocus:
		if v < 1.5 {
			return M15AgentClick{Kind: "set", V: 2}
		}
		return M15AgentClick{Kind: "set", V: 3}
	case v > 2.02:
		return M15AgentClick{Kind: "refocus-full"}
	}
	return M15AgentClick{Kind: "switch", V: 2}
}

// M15ItemClick is zoom-path.ts · ItemClick: kind set|jump-full|item-full|none.
type M15ItemClick struct {
	Kind string
	Dir  M15Dir
	V    float64
}

// M15ItemClickAt is zoom-path.ts · itemClick.
func M15ItemClickAt(dir M15Dir, v float64) M15ItemClick {
	switch {
	case v < -1.05:
		return M15ItemClick{Kind: "set", Dir: dir, V: -1}
	case dir == M15Agents && v > 0.6:
		return M15ItemClick{Kind: "jump-full"}
	case dir == M15Items && v > -0.05:
		return M15ItemClick{Kind: "item-full"}
	case v < 0.6:
		return M15ItemClick{Kind: "set", Dir: M15Items, V: 0}
	}
	return M15ItemClick{Kind: "none"}
}
