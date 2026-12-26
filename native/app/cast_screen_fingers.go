package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// Fingers on a computer's screen. A phone's own screen and a web page take them as touches
// (cast_touch.go); a computer has one pointer and a wheel. One finger is the pointer: a tap
// where it landed, and a drag once it has gone further than a tap may. Two fingers are the
// wheel: what is under them goes with them, and lifted as they move it goes on and slows.
//
// The machine hears one finger as before (touchstart, touchmove, touchend). A second finger
// is the same message it always was, which withdraws the first one's press; the wheels follow.

const (
	// A flick is let go faster than this (view points a second), and has stopped under the other.
	flickFrom = 150
	flickStop = 20
	// What a sixtieth of a second leaves of a flick's speed: it is over in under a second, so a
	// line that is behind has little of it still to show once a finger stops it.
	flickKeep = 0.93
	// The stretch of the pan its speed is read off, and how long fingers may rest before the lift.
	flickOver = 100 * time.Millisecond
	flickRest = 80 * time.Millisecond
	flickStep = 16 * time.Millisecond
)

type spot struct{ x, y float64 }

type spotAt struct {
	spot
	at time.Time
}

// screenHand is what the fingers on a computer's screen are doing. Spots are the view's points.
type screenHand struct {
	scale  float64 // pixels of the frame to a point of the display, as the frame said (0: it did not)
	drags  uint64  // the finger that went further than a tap may
	pan    bool    // two fingers are down
	aim    spot    // where the wheel turns: the frame's point between the fingers as the second landed
	trail  []spotAt
	owed   spot // of a display point, not yet sent
	speed  spot // of the flick, view points a second; zero when there is none
	flickT time.Time
}

// framed notes a frame's own scale (cast-viewer.ts · displayScale).
func (h *screenHand) framed(m map[string]any) {
	if meta, ok := m["meta"].(map[string]any); ok {
		if scale, ok := num(meta, "displayScale"); ok && scale > 0 {
			h.scale = scale
		}
	}
}

// pointsPer is how many points of the display a point of the view covers, for a frame of
// frameW pixels drawn viewW points wide.
func (h *screenHand) pointsPer(frameW, viewW float32) float64 {
	if frameW <= 0 || viewW <= 0 {
		return 1
	}
	scale := h.scale
	if scale <= 0 {
		scale = 1
	}
	return float64(frameW/viewW) / scale
}

// isComputer is whether the card is a computer's screen or window, by its own status.
func (v *castView) isComputer() bool { return v.device != nil && v.device.Use == "computer" }

// screenFingers reads the fingers since the last build: one for the machine's pointer, two for its wheel.
func (v *castView) screenFingers(c *ui.Context, touches []ui.Touch, toFrame func(x, y float32) (float64, float64), pointsPer float64) {
	h := &v.hand
	var down, up []ui.Touch
	two := v.touch.multi || len(touches) > 1 // with a second finger there, the first one's way is the pan's
	for _, t := range touches {
		switch t.Phase {
		case ui.TouchEnded, ui.TouchCanceled:
			up = append(up, t)
			continue
		case ui.TouchBegan:
			h.speed = spot{} // a finger that lands stops the flick
		}
		if two || h.drags != t.ID && !isFar(t) {
			if t.Phase != ui.TouchBegan {
				continue
			}
			t.X, t.Y = t.StartX, t.StartY // landed, and no more than that yet
		} else {
			h.drags = t.ID
		}
		down = append(down, t)
	}
	v.touches(down, toFrame)
	v.panned(c.Now(), touches, toFrame, pointsPer)
	v.touches(up, toFrame)
	if h.pan && len(v.touch.contacts) == 0 {
		h.lift(c.Now(), up)
	}
	v.flick(c, pointsPer)
}

// isFar is a finger gone further than a tap may: what p3TapSlop calls a tap is one on the machine too.
func isFar(t ui.Touch) bool {
	return math.Hypot(float64(t.X-t.StartX), float64(t.Y-t.StartY)) > p3TapSlop
}

// panned turns the wheel by what the point between the two fingers moved.
func (v *castView) panned(now time.Time, touches []ui.Touch, toFrame func(x, y float32) (float64, float64), pointsPer float64) {
	h := &v.hand
	if !v.touch.multi || len(v.touch.contacts) != 2 {
		return
	}
	var from, to spot
	seen := 0
	for _, t := range touches {
		if t.ID != v.touch.contacts[0].pointerID && t.ID != v.touch.contacts[1].pointerID {
			continue
		}
		seen++
		x, y := t.X, t.Y
		if t.Phase == ui.TouchBegan {
			x, y = t.StartX, t.StartY
		}
		from = spot{from.x + float64(x)/2, from.y + float64(y)/2}
		to = spot{to.x + float64(t.X)/2, to.y + float64(t.Y)/2}
	}
	if seen != 2 {
		return
	}
	if !h.pan {
		x, y := toFrame(float32(from.x), float32(from.y))
		h.pan, h.aim, h.owed, h.trail = true, spot{x, y}, spot{}, []spotAt{{from, now}}
	}
	last := h.trail[len(h.trail)-1]
	if to == last.spot {
		return
	}
	h.trail = append(h.trail, spotAt{to, now})
	for len(h.trail) > 2 && now.Sub(h.trail[0].at) > flickOver {
		h.trail = h.trail[1:]
	}
	v.wheel(spot{to.x - last.x, to.y - last.y}, pointsPer)
}

// wheel sends a move of the content by so much of the view, in whole points of the display; the rest is owed.
func (v *castView) wheel(by spot, pointsPer float64) {
	h := &v.hand
	owed := spot{h.owed.x - by.x*pointsPer, h.owed.y - by.y*pointsPer}
	dx, dy := math.Trunc(owed.x), math.Trunc(owed.y)
	h.owed = spot{owed.x - dx, owed.y - dy}
	if dx == 0 && dy == 0 {
		return
	}
	v.send(map[string]any{"t": "wheel", "x": h.aim.x, "y": h.aim.y, "dx": dx, "dy": dy}, true)
}

// lift ends the pan; let go as they moved, the fingers leave their speed behind.
func (h *screenHand) lift(now time.Time, up []ui.Touch) {
	trail := h.trail
	h.pan, h.trail, h.drags = false, nil, 0
	for _, t := range up {
		if t.Phase == ui.TouchCanceled {
			return
		}
	}
	last := trail[len(trail)-1]
	if now.Sub(last.at) > flickRest {
		return
	}
	first := trail[0]
	over := last.at.Sub(first.at).Seconds()
	if over <= 0 {
		return
	}
	speed := spot{(last.x - first.x) / over, (last.y - first.y) / over}
	if math.Hypot(speed.x, speed.y) >= flickFrom {
		h.speed, h.flickT = speed, now
	}
}

// flick carries the content on after a pan let go as it moved, slower each frame.
func (v *castView) flick(c *ui.Context, pointsPer float64) {
	h := &v.hand
	if h.speed == (spot{}) {
		return
	}
	now := c.Now()
	dt := min(now.Sub(h.flickT).Seconds(), 0.1)
	h.flickT = now
	keep := math.Pow(flickKeep, dt*60)
	h.speed = spot{h.speed.x * keep, h.speed.y * keep}
	if math.Hypot(h.speed.x, h.speed.y) < flickStop || !v.canDrive() {
		h.speed = spot{}
		return
	}
	if dt > 0 {
		v.wheel(spot{h.speed.x * dt, h.speed.y * dt}, pointsPer)
	}
	c.After(flickStep)
}
