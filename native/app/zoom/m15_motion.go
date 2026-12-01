package zoom

import "math"

// THE ZOOM'S MOTION (use-zoom-motion.ts · tick). The store holds where the
// view is going (dir, v, a jump counter); this holds the value the eye has
// reached, and walks it there by frames: an exponential approach, 90 ms to
// close 63% of the way, never a timer, so a new target mid-way just bends it.

// M15Target is what the zoom store says: the path, the value, and the jump
// counter (a jump across paths — zoomStore.jumpTo — cuts instead of zooming).
type M15Target struct {
	Dir  M15Dir
	V    float64
	Jump int
}

// M15Hover is the fold round a hovered agent: who, how far it has come, where
// it goes, and who is next once it has gone.
type M15Hover struct {
	ID     string
	Amt    float64
	Target float64
	Next   string
}

// M15Motion is use-zoom-motion.ts's moving ref, hovering ref, jump and last.
type M15Motion struct {
	Dir     M15Dir
	V       float64
	Leaving string
	Amount  float64
	Hover   M15Hover
	Jump    int
	aim     M15Target
	last    float64
}

// M15NewMotion starts at rest where the store is.
func M15NewMotion(t M15Target) *M15Motion {
	return &M15Motion{Dir: t.Dir, V: t.V, Jump: t.Jump, aim: t}
}

// Target is where the store says the zoom goes.
func (at *M15Motion) Target() M15Target { return at.aim }

// SetTarget points the zoom somewhere new; the next Step walks it there.
func (at *M15Motion) SetTarget(t M15Target) { at.aim = t }

// Step is one frame at now (ms). ghost: the path was cut (across paths, or a
// jump), and the old view's snapshot fades for 220 ms over the new one.
func (at *M15Motion) Step(now float64, target M15Target, reduced bool) (ghost bool) {
	dt := 16.0
	if at.last != 0 {
		dt = math.Min(64, now-at.last)
	}
	// Two frames can share a millisecond (a test's clock, a fast frame): a step
	// of nothing would hold the zoom there for as long as it lasts.
	if dt <= 0 {
		dt = 1e-3
	}
	at.last = now
	// The two paths meet at the workspaces and draw the same there: the zoom walks down the other side.
	if at.Jump == target.Jump && at.Dir != target.Dir && at.V <= -1+0.001 {
		at.Dir = target.Dir
	}
	if at.Jump != target.Jump || at.Dir != target.Dir {
		ghost = !reduced
		at.Dir, at.V, at.Jump = target.Dir, target.V, target.Jump
	} else if reduced {
		at.V = target.V
	} else {
		at.V += (target.V - at.V) * (1 - math.Exp(-dt/90))
	}
	if math.Abs(target.V-at.V) < 0.0005 {
		at.V = target.V
	}
	if at.Leaving != "" {
		at.Amount *= math.Exp(-dt / 75)
		if at.Amount < 0.002 {
			at.Leaving, at.Amount = "", 0
		}
	}
	hv := &at.Hover
	if reduced {
		hv.Amt = hv.Target
	} else {
		hv.Amt += (hv.Target - hv.Amt) * (1 - math.Exp(-dt/110))
	}
	if math.Abs(hv.Target-hv.Amt) < 0.002 {
		hv.Amt = hv.Target
	}
	if hv.Amt == 0 && hv.Target == 0 {
		hv.ID, hv.Next = hv.Next, ""
		if hv.ID != "" {
			hv.Target = 1
		}
	}
	return ghost
}

// Moving says whether another frame is wanted; at rest the clock restarts
// (the next frame after a rest steps 16 ms, as the TS does with last = 0).
func (at *M15Motion) Moving(target M15Target) bool {
	if at.V != target.V || at.Leaving != "" || at.Hover.Amt != at.Hover.Target {
		return true
	}
	at.last = 0
	return false
}

// SetHover is use-zoom-motion.ts · hover: "" when the pointer left.
func (at *M15Motion) SetHover(id string) {
	hv := &at.Hover
	switch {
	case id == "":
		hv.Target, hv.Next = 0, ""
	case id == hv.ID:
		hv.Target, hv.Next = 1, ""
	case hv.ID == "" || hv.Amt < 0.02:
		hv.ID, hv.Target, hv.Next = id, 1, ""
	default:
		hv.Target, hv.Next = 0, id
	}
}

// M15FullKind is who owns the full view at the value the eye has reached:
// "agent", "item" or "". Enter late and leave early (hysteresis), so a
// zoom resting near the edge does not mount and unmount the real view.
func M15FullKind(dir M15Dir, v float64, was string) string {
	kind := "agent"
	enter, stay := v > 2.85, v > 2.4
	if dir == M15Items {
		kind, enter, stay = "item", v > 0.85, v > 0.4
	}
	if was != "" && was != kind {
		return ""
	}
	if enter || (was == kind && stay) {
		return kind
	}
	return ""
}

// M15GhostMS is how long a cut's snapshot takes to fade (use-zoom-motion.ts · ghost.animate).
const M15GhostMS = 220

// M15SettleMS is when a released zoom inside the passage settles on its nearer end (use-zoom-motion.ts · go).
const M15SettleMS = 220
