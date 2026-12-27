package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// A press needs more than a key shows: 44 points under a finger (Apple's and Material's rule),
// 24 under a pointer (WCAG 2.2's least). The app's keys are drawn smaller than that, as small
// as their bars, so what takes the press is larger than what is drawn: a clear box round the
// key (slopBox, slopBoxAt, slopRound), or the key's own box grown in place (slop.grow). Either
// reaches into the free space beside the key, which is drawn where and as it was: nothing on
// the page moves, and a press that lands beside a key is still its own.
const (
	fingerFloor  = 44
	pointerFloor = 24
)

// pressFloor is the least side of what takes a press on this device.
func pressFloor(c *ui.Context) float32 {
	if fingerFirst(c) {
		return fingerFloor
	}
	return pointerFloor
}

// slop is how far past a key a press is still the key's: above it, on its right, below it and
// on its left.
type slop struct{ top, right, bottom, left float32 }

// evenSlop reaches x past a key on its left and on its right, and y above and below.
func evenSlop(x, y float32) slop { return slop{top: y, right: x, bottom: y, left: x} }

// hitSlop is the slop of a key w by h on this device: as far as the device's floor, and no
// further than x past the key on its left and right and y above and below, the free space
// between the key and what stands beside it. A key as large as the floor has none. It is whole
// points, so the key stands on the same pixels with it as without, at any scale of the screen.
func hitSlop(c *ui.Context, w, h, x, y float32) slop {
	floor := pressFloor(c)
	side := func(size, most float32) float32 {
		return min(most, float32(math.Ceil(float64(max(0, floor-size)/2))))
	}
	return evenSlop(side(w, x), side(h, y))
}

// past reaches d further on every side: for a key drawn d inside its own box.
func (m slop) past(d float32) slop {
	return slop{top: m.top + d, right: m.right + d, bottom: m.bottom + d, left: m.left + d}
}

// key is the key's own place in r, the place of what takes its press.
func (m slop) key(r ui.Rect) ui.Rect {
	return ui.Rect{X: r.X + m.left, Y: r.Y + m.top, W: r.W - m.left - m.right, H: r.H - m.top - m.bottom}
}

// slopFace is what a key only draws, inside the clear box that takes its press: it ignores
// input, so that all of the box is the box's own. The toolkit aims a finger that lands on what
// takes no press at the nearest thing that does (ui/touch.go · aimTouch), and it asks only the
// innermost element under the finger: a face that took the finger's landing was "nothing", and
// a finger on a key's edge went to the key beside it (0.8.378: the right of Agents opened
// Artifacts). Every key drawn in a slopBox, a slopBoxAt or a slopRound is drawn through it
// (hit_slop_finger_test.go reads the sources for that), and so are the words of a key that
// stands in a band that drags or under another key (the model's line in an agent's head). See
// postmortem/2026-12-01-a-finger-on-one-key-pressed-the-key-beside-it.md.
func slopFace(face ui.Element) ui.Element { return face.IgnoreInput(true) }

// slopBox is the clear box that takes the press for a key drawn w by h inside it. It stands in
// a row or a column as the key alone would: its margins take back what the slop adds, so
// nothing beside it moves. The caller keys and labels it, draws the key inside it (slopFace)
// and gives it its press with tapButtonIn or tapFeelIn, whose veil stays on the key.
func slopBox(c *ui.Context, w, h float32, m slop) ui.Element {
	return ui.Box(c).Size(w+m.left+m.right, h+m.top+m.bottom).Padding(m.top, m.right, m.bottom, m.left).
		Margin(-m.top, -m.right, -m.bottom, -m.left).AlignItems(ui.Center).Justify(ui.Center)
}

// slopBoxAt is slopBox in a bar that places its keys itself, by their right and top: the key
// stays where it was.
func slopBoxAt(c *ui.Context, right, top, w, h float32, m slop) ui.Element {
	return ui.Box(c).Absolute().Right(right-m.right).Top(top-m.top).Size(w+m.left+m.right, h+m.top+m.bottom).
		Padding(m.top, m.right, m.bottom, m.left).AlignItems(ui.Center).Justify(ui.Center)
}

// slopRound is slopBox for a key as large as its words make it: the clear box round it.
func slopRound(c *ui.Context, m slop) ui.Element {
	return ui.Box(c).Padding(m.top, m.right, m.bottom, m.left).Margin(-m.top, -m.right, -m.bottom, -m.left)
}

// grow gives el its slop in place, for a key that paints nothing of its own and has no margin
// (a line of words, a glyph): el is as much larger, its content stays where it was, and its
// margins take back what it gained. pad is el's own padding, as Padding takes it (none, or
// top, right, bottom and left): the slop is added to it.
func (m slop) grow(el ui.Element, pad ...float32) ui.Element {
	var p [4]float32
	if len(pad) == 4 {
		p = [4]float32(pad)
	}
	if m == (slop{}) && len(pad) == 0 {
		return el
	}
	return el.Padding(p[0]+m.top, p[1]+m.right, p[2]+m.bottom, p[3]+m.left).
		Margin(-m.top, -m.right, -m.bottom, -m.left)
}
