package app

import (
	"math"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"
)

// Fingers on a computer's screen. A phone's own screen and a web page take them as touches
// (cast_touch.go); a computer has one pointer and a wheel. One finger is the pointer: a tap
// where it landed, a drag once it has gone further than a tap may, and held still for half a
// second a right click there and then, so its menu opens under the finger. Two fingers that go
// apart or together bring the picture nearer or back (cast_zoom.go); two that go the same way
// move what is under them with them: the picture brought nearer first, and from its edge on
// the machine's wheel. Lifted as they move, it goes on and slows.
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
	// How far each of two fingers goes before it is told whether they pan or pinch; how far one
	// goes alone to be a pinch about the other (a build can see one's move before the other's);
	// and the least they can be apart for the pinch to be measured by.
	pairSlop  = 4
	pairAlone = 24
	pairNear  = 24
	// A finger's second tap this soon and this near is meant for the spot of the first: a system
	// counts a double click only within a few points of its own, where no finger lands twice.
	tapAgainIn = 400 * time.Millisecond
	tapAgainBy = 16
)

type spot struct{ x, y float64 }

type spotAt struct {
	spot
	at time.Time
}

// pairOf is what two fingers on the screen are doing.
type pairOf int

const (
	pairNone pairOf = iota
	pairLanded
	pairPans
	pairPinches
)

// tapSpot is where a lone finger last tapped: in the view, and in the frame.
type tapSpot struct {
	view, frame spot
	down        float64 // how far down the picture, of its height: a frame of another size keeps it
	at          time.Time
}

// screenHand is what the fingers on a computer's screen are doing. Spots are the view's points.
type screenHand struct {
	scale  float64 // pixels of the frame to a point of the display, as the frame said (0: it did not)
	drags  uint64  // the finger that went further than a tap may
	pair   pairOf
	aim    spot    // where the wheel turns: the frame's point between the fingers as the second landed
	landed [2]spot // where the two were as the second landed
	apart  float64 // how far the fingers were as the pinch began
	looked castZoom
	trail  []spotAt // the point between them, over the last moment of the pan
	went   spot     // all the pan's way, which says the axis it means
	turned bool     // the pan has reached the machine's wheel, so its flick may too
	tapped tapSpot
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

// screenFingers reads the fingers since the last build: one for the machine's pointer, two for
// its wheel and for the picture's zoom.
func (v *castView) screenFingers(c *ui.Context, touches []ui.Touch, held bool, toFrame func(x, y float32) (float64, float64), s castStand) {
	h, before := &v.hand, v.zoom
	var down, up []ui.Touch
	two := v.touch.multi || len(touches) > 1 // with a second finger there, the first one's way is the pair's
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
		if t.Phase == ui.TouchBegan && !two && h.again(c.Now(), t) {
			at := h.tapped.view
			if h.drags != t.ID {
				t.X, t.Y = float32(at.x), float32(at.y)
			}
			t.StartX, t.StartY = float32(at.x), float32(at.y)
		}
		down = append(down, t)
	}
	v.touches(down, toFrame)
	v.paired(c.Now(), touches, toFrame, s)
	if held {
		v.rightClick()
	}
	for _, t := range up {
		if t.Phase == ui.TouchCanceled {
			v.withdraw() // the system took it: nothing was tapped
		}
		if t.Phase == ui.TouchEnded && !v.touch.multi && h.drags != t.ID && len(v.touch.contacts) == 1 && v.touch.contacts[0].pointerID == t.ID {
			h.tap(c.Now(), t, v.touch.contacts[0], s)
			v.rang(c, h.tapped.frame)
		}
	}
	v.touches(up, toFrame)
	if h.pair != pairNone && len(v.touch.contacts) == 0 {
		v.lift(c.Now(), up)
	}
	v.flick(c, s)
	v.tellZoom(c)
	if v.zoom != before {
		c.Invalidate() // the picture was laid out before the fingers were read
	}
}

// withdraw takes the touch back from the machine, unlifted: it taps nothing.
func (v *castView) withdraw() (touchContact, bool) {
	if v.touch.multi || len(v.touch.contacts) != 1 {
		return touchContact{}, false
	}
	at := v.touch.contacts[0]
	v.touch, v.tap.on, v.fingerDown = touchGesture{}, false, false
	v.send(map[string]any{"t": "touchcancel"}, true)
	return at, true
}

// rightClick is a lone finger held still (Element.LongPressed, which ticks the phone): the
// touch is withdrawn and the right button clicks where it landed. The lift then does nothing.
func (v *castView) rightClick() {
	if len(v.touch.contacts) != 1 || v.hand.drags == v.touch.contacts[0].pointerID {
		return
	}
	if at, ok := v.withdraw(); ok {
		v.send(map[string]any{"t": "down", "x": at.x, "y": at.y, "button": "right"}, true)
		v.send(map[string]any{"t": "up", "x": at.x, "y": at.y, "button": "right"}, true)
	}
}

// isFar is a finger gone further than a tap may: what p3TapSlop calls a tap is one on the machine too.
func isFar(t ui.Touch) bool {
	return math.Hypot(float64(t.X-t.StartX), float64(t.Y-t.StartY)) > p3TapSlop
}

// again is whether a finger lands for the second tap of a row.
func (h *screenHand) again(now time.Time, t ui.Touch) bool {
	at := h.tapped
	return !at.at.IsZero() && now.Sub(at.at) <= tapAgainIn && math.Hypot(float64(t.StartX)-at.view.x, float64(t.StartY)-at.view.y) <= tapAgainBy
}

// tap notes a lone finger's tap, where the machine was told of it. A row of taps keeps the first one's spot.
func (h *screenHand) tap(now time.Time, t ui.Touch, told touchContact, s castStand) {
	view := spot{float64(t.StartX), float64(t.StartY)}
	frame := spot{told.x, told.y}
	if !h.tapped.at.IsZero() && frame == h.tapped.frame {
		view = h.tapped.view
	}
	h.tapped = tapSpot{view: view, frame: frame, down: told.y / math.Max(1, float64(s.ph)), at: now}
}

// paired moves the picture, or turns the machine's wheel, by what the two fingers did.
func (v *castView) paired(now time.Time, touches []ui.Touch, toFrame func(x, y float32) (float64, float64), s castStand) {
	h := &v.hand
	if !v.touch.multi || len(v.touch.contacts) != 2 {
		return
	}
	var from, to [2]spot
	seen := 0
	for _, t := range touches {
		if seen == 2 || t.ID != v.touch.contacts[0].pointerID && t.ID != v.touch.contacts[1].pointerID {
			continue
		}
		to[seen] = spot{float64(t.X), float64(t.Y)}
		from[seen] = to[seen]
		if t.Phase == ui.TouchBegan {
			from[seen] = spot{float64(t.StartX), float64(t.StartY)}
		}
		seen++
	}
	if seen != 2 {
		return
	}
	if h.pair == pairNone {
		mid := between(from)
		x, y := toFrame(float32(mid.x), float32(mid.y))
		h.pair, h.aim, h.owed, h.went, h.turned = pairLanded, spot{x, y}, spot{}, spot{}, false
		h.trail, h.landed = []spotAt{{mid, now}}, from
	}
	mid, apart := between(to), apartBy(to)
	last := h.trail[len(h.trail)-1]
	if h.pair == pairLanded {
		h.pair = pairDoes(spot{to[0].x - h.landed[0].x, to[0].y - h.landed[0].y}, spot{to[1].x - h.landed[1].x, to[1].y - h.landed[1].y})
		switch h.pair {
		case pairLanded:
			return
		case pairPinches:
			// Measured from here, so it begins without a jump.
			h.apart, h.looked, h.trail = apart, v.zoom, []spotAt{{mid, now}}
			return
		}
	}
	if h.pair == pairPinches {
		v.zoom = h.looked.pinched(s, h.trail[0].spot, mid, apart/h.apart)
		return
	}
	if mid == last.spot {
		return
	}
	h.trail = append(h.trail, spotAt{mid, now})
	for len(h.trail) > 2 && now.Sub(h.trail[0].at) > flickOver {
		h.trail = h.trail[1:]
	}
	v.slide(spot{mid.x - last.x, mid.y - last.y}, s, true)
}

// pairDoes tells a pan from a pinch by the way each finger went: the same way, or not.
func pairDoes(a, b spot) pairOf {
	la, lb := math.Hypot(a.x, a.y), math.Hypot(b.x, b.y)
	switch {
	case min(la, lb) >= pairSlop && a.x*b.x+a.y*b.y > 0:
		return pairPans
	case min(la, lb) >= pairSlop, max(la, lb) >= pairAlone:
		return pairPinches
	}
	return pairLanded
}

func between(p [2]spot) spot { return spot{(p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2} }

func apartBy(p [2]spot) float64 { return math.Max(pairNear, math.Hypot(p[0].x-p[1].x, p[0].y-p[1].y)) }

// slide moves what is seen by so much of the view: the picture brought nearer, and, where its
// edge holds it, the machine's own content (wheels is false for a flick that is the picture's alone).
func (v *castView) slide(by spot, s castStand, wheels bool) {
	h := &v.hand
	next, left := v.zoom.slid(s, by)
	v.zoom = next
	if !wheels {
		return
	}
	// A pan along one axis drifts along the other: the drift turns no wheel, as on a trackpad.
	h.went = spot{h.went.x + by.x, h.went.y + by.y}
	if x, y := math.Abs(h.went.x), math.Abs(h.went.y); x < y/2 {
		left.x = 0
	} else if y < x/2 {
		left.y = 0
	}
	_, _, fw, _ := next.place(s.w, s.h, s.pw, s.ph)
	pointsPer := h.pointsPer(s.pw, fw)
	owed := spot{h.owed.x - left.x*pointsPer, h.owed.y - left.y*pointsPer}
	dx, dy := math.Trunc(owed.x), math.Trunc(owed.y)
	h.owed = spot{owed.x - dx, owed.y - dy} // whole points of the display go; the rest is owed
	if dx == 0 && dy == 0 {
		return
	}
	h.turned = true
	v.send(map[string]any{"t": "wheel", "x": h.aim.x, "y": h.aim.y, "dx": dx, "dy": dy}, true)
}

// lift ends what the pair did; a pan let go as it moved leaves its speed behind.
func (v *castView) lift(now time.Time, up []ui.Touch) {
	h := &v.hand
	pair, trail := h.pair, h.trail
	h.pair, h.trail, h.drags = pairNone, nil, 0
	if v.zoom.on() && v.zoom.k < zoomSnap {
		v.zoom = castZoom{}
	}
	if pair != pairPans || slices.ContainsFunc(up, func(t ui.Touch) bool { return t.Phase == ui.TouchCanceled }) {
		return
	}
	first, last := trail[0], trail[len(trail)-1]
	over := last.at.Sub(first.at).Seconds()
	if over <= 0 || now.Sub(last.at) > flickRest {
		return
	}
	speed := spot{(last.x - first.x) / over, (last.y - first.y) / over}
	if math.Hypot(speed.x, speed.y) >= flickFrom {
		h.speed, h.flickT = speed, now
	}
}

// flick carries what the pan moved on after the lift, slower each frame.
func (v *castView) flick(c *ui.Context, s castStand) {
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
		v.slide(spot{h.speed.x * dt, h.speed.y * dt}, s, h.turned)
	}
	c.After(flickStep)
}
