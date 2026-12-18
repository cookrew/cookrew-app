package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// A finger on the live page (MobileBrowserFrame.tsx, browser-stream.ts ·
// updateTouchGesture): touches go to the page as touches, not as a mouse, so a
// tap is the page's own tap and a swipe scrolls it as a phone's would. One
// finger keeps the scalar wire shape; once a second lands the gesture speaks
// in two numbered contacts until every finger is up.

type touchContact struct {
	pointerID uint64
	id        int // 0 or 1, the slot on the wire
	x, y      float64
}

type touchGesture struct {
	contacts []touchContact
	multi    bool
}

func touchMsg(t string, x, y float64) map[string]any { return map[string]any{"t": t, "x": x, "y": y} }

func multiTouchMsg(t string, contacts []touchContact) map[string]any {
	points := []any{}
	for i, c := range contacts {
		if i == 2 {
			break
		}
		points = append(points, map[string]any{"id": c.id, "x": c.x, "y": c.y})
	}
	return map[string]any{"t": t, "points": points}
}

// update advances the gesture by one finger's start, move or end; ok=false when it is not the gesture's.
func (g touchGesture) update(phase string, pointerID uint64, x, y float64) (touchGesture, map[string]any, bool) {
	index := -1
	for i, c := range g.contacts {
		if c.pointerID == pointerID {
			index = i
		}
	}
	if phase == "start" {
		if index != -1 || len(g.contacts) >= 2 {
			return g, nil, false
		}
		id := 0
		for _, c := range g.contacts {
			if c.id == 0 {
				id = 1
			}
		}
		contacts := append(append([]touchContact{}, g.contacts...), touchContact{pointerID, id, x, y})
		multi := g.multi || len(contacts) == 2
		next := touchGesture{contacts, multi}
		if multi {
			return next, multiTouchMsg("touchstart", contacts), true
		}
		return next, touchMsg("touchstart", x, y), true
	}
	if index == -1 {
		return g, nil, false
	}
	updated := append([]touchContact{}, g.contacts...)
	updated[index].x, updated[index].y = x, y
	if phase == "move" {
		next := touchGesture{updated, g.multi}
		if g.multi {
			return next, multiTouchMsg("touchmove", updated), true
		}
		return next, touchMsg("touchmove", x, y), true
	}
	if g.multi {
		return touchGesture{}, map[string]any{"t": "touchend"}, true
	}
	return touchGesture{}, touchMsg("touchend", x, y), true
}

// release lets every finger go, as the page stops taking input.
func (g touchGesture) release() (touchGesture, map[string]any, bool) {
	if len(g.contacts) == 0 {
		return g, nil, false
	}
	if g.multi {
		return touchGesture{}, map[string]any{"t": "touchend"}, true
	}
	return touchGesture{}, touchMsg("touchend", g.contacts[0].x, g.contacts[0].y), true
}

// framePoint is browser-stream.ts · viewToFramePoint: a view point as a point
// of the frame's own pixels, clamped to the frame.
func framePoint(viewX, viewY, fitX, fitY, fitW, fitH, frameW, frameH float64) (float64, float64) {
	if fitW <= 0 || fitH <= 0 {
		return 0, 0
	}
	sx, sy := fitW/frameW, fitH/frameH
	return math.Max(0, math.Min(frameW, (viewX-fitX)/sx)), math.Max(0, math.Min(frameH, (viewY-fitY)/sy))
}

// fingerInput is what the window makes of a finger besides its touch — a
// press, a move, the scroll of a pan and its fling — which the page has as
// the touch already; true when ev is that and is not the page's again.
func (v *castView) fingerInput(ev ui.InputEvent) bool {
	switch ev.Kind {
	case ui.InputPointerDown, ui.InputPointerUp, ui.InputPointerMove:
		if ev.Pointer == ui.PointerTouch {
			v.fingered = true
			if ev.Kind != ui.InputPointerMove {
				v.fingerDown = ev.Kind == ui.InputPointerDown
			}
			return true
		}
		if ev.Kind == ui.InputPointerDown {
			v.fingered = false
		}
	case ui.InputScroll:
		if v.fingerDown || len(v.touch.contacts) > 0 || v.fingered && ev.Momentum {
			return true
		}
		if !ev.Momentum {
			v.fingered = false
		}
	}
	return false
}

// releaseKind is input that only lets go: it may cross an activity hold, never a revision.
func releaseKind(t any) bool { return t == "up" || t == "touchend" || t == "touchcancel" }

// touches reads the fingers on the page since the last build and sends them.
func (v *castView) touches(touches []ui.Touch, toFrame func(x, y float32) (float64, float64)) {
	for _, t := range touches {
		phase := ""
		switch t.Phase {
		case ui.TouchBegan:
			phase = "start"
		case ui.TouchMoved:
			phase = "move"
		case ui.TouchEnded, ui.TouchCanceled:
			phase = "end"
		}
		if phase == "" {
			continue
		}
		if phase == "start" {
			// A finger that landed and moved before this build: its landing first.
			x, y := toFrame(t.StartX, t.StartY)
			next, msg, ok := v.touch.update("start", t.ID, x, y)
			if !ok {
				continue
			}
			v.touch = next
			v.send(msg, true)
			// One finger alone may be a tap (p3_fields.go); a second makes it a gesture.
			v.tap = tapWatch{on: !next.multi, id: t.ID, at: nowMs()}
			if t.X == t.StartX && t.Y == t.StartY {
				continue
			}
			phase = "move"
		}
		x, y := toFrame(t.X, t.Y)
		multi := v.touch.multi
		next, msg, ok := v.touch.update(phase, t.ID, x, y)
		if !ok {
			continue
		}
		v.touch = next
		v.send(msg, true)
		if phase == "end" && t.Phase == ui.TouchEnded && v.tap.on && v.tap.id == t.ID && !multi {
			v.tap.on = false
			if now := nowMs(); isTap(t.StartX, t.StartY, t.X, t.Y, v.tap.at, now) {
				v.tappedPage(x, y, now)
			}
		}
	}
}

// tapWatch is the one finger that may yet be a tap.
type tapWatch struct {
	on bool
	id uint64
	at float64
}
