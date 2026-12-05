package app

import (
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE CREW, ARRANGED BY HAND (use-zoom-motion.ts · dragStart, crew-slots.ts;
// owner, 2026-12-05: one arrangement on the desktop, the console and a phone).
// A face pressed by a mouse or a pen and moved past a few px is a drag: it
// follows the pointer, and dropped on another agent the two swap places. The
// machine keeps the swaps (FleetWorkspace.Slots; the daemon swaps them, so two
// views swapping at once both land); a drop shows at once here, and the feed
// settles it. A finger never drags: on a phone it taps, and the crew scrolls.

const (
	crewDragStart = 5  // use-zoom-motion.ts · DRAG_START_PX, px on screen
	crewDropReach = 56 // zoom-frame.ts · DROP_REACH, the crew's units
	// crewLocalFor is how long a drop's swaps stand over the feed's before the feed is believed again.
	crewLocalFor = 6 * time.Second
)

type crewDrag struct {
	id     string
	dx, dy float64 // px on screen since the press
	moved  bool
	dropOn string
	seen   bool // still held in this frame
}

type crewLocal struct {
	slots map[string]string
	at    time.Time
}

// crewHands is the crew's drag and the swaps a drop made, between frames.
type crewHands struct {
	drag    *crewDrag
	pointer ui.PointerType
	local   map[string]crewLocal
	// dropped is the face a drag just let go of, for the frames its release's click may still come in.
	dropped       string
	droppedFrames int
}

// crewSlotsOf is a workspace's swaps: a drop's own while the machine has not said otherwise, else the feed's.
func (s *Store) crewSlotsOf(ws *FleetWorkspace) map[string]string {
	if l, ok := s.crew.local[ws.ID]; ok {
		if sameSlots(l.slots, ws.Slots) || time.Since(l.at) > crewLocalFor {
			delete(s.crew.local, ws.ID)
		} else {
			return l.slots
		}
	}
	return ws.Slots
}

func sameSlots(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

// crewSwap swaps a and b: at once here, and on the machine. A refusal puts back the feed's.
func (s *Store) crewSwap(ws *FleetWorkspace, a, b string) {
	if s.crew.local == nil {
		s.crew.local = map[string]crewLocal{}
	}
	wsID := ws.ID
	s.crew.local[wsID] = crewLocal{zoom.Swapped(s.crewSlotsOf(ws), a, b), time.Now()}
	sw, ok := s.src.(source.CrewSwap)
	if !ok || s.update == nil {
		return // a source that cannot: the swap holds on this page only
	}
	ctx := s.ctx
	go func() {
		slots, err := sw.SwapCrew(ctx, wsID, a, b)
		s.update(func() {
			if err != nil {
				delete(s.crew.local, wsID)
				return
			}
			s.crew.local[wsID] = crewLocal{slots, time.Now()}
		})
	}()
}

// crewDragFrame starts the crew's frame: a drag not held in the last one has ended.
func (s *Store) crewDragFrame() {
	if d := s.crew.drag; d != nil {
		d.seen = false
	}
	if s.crew.droppedFrames > 0 {
		s.crew.droppedFrames--
	} else {
		s.crew.dropped = ""
	}
}

// crewFace wires one crew face for the drag: who presses it, and how far a held press moved.
// at is where the crew lays every face out (the crew's units), K the stop's camera.
func (s *Store) crewFace(av ui.Element, id string, at map[string]zoom.Pos, K cam) {
	av.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			s.crew.pointer = ev.Pointer
		}
	})
	dx, dy, held := av.Dragged()
	if !held || s.crew.pointer == ui.PointerTouch {
		return
	}
	d := s.crew.drag
	if d == nil || d.id != id {
		d = &crewDrag{id: id}
		s.crew.drag = d
	}
	d.seen = true
	d.dx += float64(dx)
	d.dy += float64(dy)
	if !d.moved && math.Hypot(d.dx, d.dy) > crewDragStart {
		d.moved = true
	}
	if !d.moved {
		return
	}
	// Over another agent: the drop swaps the two (zoom-frame.ts · dropOn).
	from := at[id]
	p := zoom.Pos{X: from.X + d.dx/K.S, Y: from.Y + d.dy/K.S}
	d.dropOn = ""
	best := float64(crewDropReach)
	for other, q := range at {
		if other == id {
			continue
		}
		if dist := math.Hypot(q.X-p.X, q.Y-p.Y); dist < best {
			best, d.dropOn = dist, other
		}
	}
}

// crewDragged is where a face being dragged stands now (the crew's units), and whether it is.
func (s *Store) crewDragged(id string, p zoom.Pos, K cam) (zoom.Pos, bool) {
	d := s.crew.drag
	if d == nil || d.id != id || !d.moved {
		return p, false
	}
	return zoom.Pos{X: p.X + d.dx/K.S, Y: p.Y + d.dy/K.S}, true
}

// crewDropOn is the face a drag would swap with, for its ring.
func (s *Store) crewDropOn() string {
	if d := s.crew.drag; d != nil && d.moved {
		return d.dropOn
	}
	return ""
}

// crewClickIsDrag: the click a drag's release makes is the drag's, never the card's.
func (s *Store) crewClickIsDrag(id string) bool {
	d := s.crew.drag
	return d != nil && d.id == id && d.moved || s.crew.dropped == id
}

// crewDragDone ends the crew's frame: a drag no longer held drops, swapping if it was over another face.
func (s *Store) crewDragDone(ws *FleetWorkspace) {
	d := s.crew.drag
	if d == nil || d.seen {
		return
	}
	s.crew.drag = nil
	if d.moved {
		// The click the release makes comes in a frame or two: it is the drag's.
		s.crew.dropped, s.crew.droppedFrames = d.id, 2
	}
	if d.moved && d.dropOn != "" && ws != nil {
		s.crewSwap(ws, d.id, d.dropOn)
	}
}

// L2 is a length of the crew's units on screen, at least a pixel.
func L2(K cam, v float64) float32 { return float32(math.Max(1, v*K.S)) }
