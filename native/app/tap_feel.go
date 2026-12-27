package app

import "github.com/egoist/mygo/ui"

// The app's one press language, for everything that takes a click: the
// pointing hand over it, a veil of its own ink as the pointer comes over it
// and a deeper one while it is pressed, and a small give under the press.
//
// The veil is painted over the element (DrawOver) and reads the hover and
// the press as the window paints: the pointer coming over a button paints
// the last frame again and builds nothing (ui hoverNeeds), so a view of
// hundreds of buttons pays for one. The give follows the primary button
// wherever the pointer goes (PressedButton): shrinking the element under a
// pointer at its very edge must not take the press off it and back. It is a
// plain transform, set for as long as the press holds: an animated pose
// (AnimatePose) under a press built the whole view again some 20 times a frame.
const (
	tapHoverVeil  = 0.06 // the ink's share over a hovered element
	tapPressVeil  = 0.14 // and over a pressed one
	tapPressScale = 0.97 // how far a pressed element gives
)

// tapFeel owns b's DrawOver: an element that paints over itself another way (focusMarks)
// keeps its own look and takes no veil.
//
// tapFeel gives b, an element that takes a click, the press language: veil
// is the color of what it shows (its text, or its glyph), so a filled
// button lightens or darkens as its own ink does, on every skin, light or
// dark; radius is b's corner radius, which the veil keeps. A disabled
// element keeps its look: it takes no press.
func tapFeel(b ui.Element, veil ui.Color, radius float32) ui.Element {
	return tapFeelIn(b, veil, radius, slop{})
}

// tapFeelIn is tapFeel for what takes the press of a key drawn smaller inside it (hit_slop.go):
// the veil covers the key, and not the clear slop m round it.
func tapFeelIn(b ui.Element, veil ui.Color, radius float32, m slop) ui.Element {
	if b.IsDisabled() {
		return b
	}
	b.Cursor(ui.CursorPointer)
	if btn, ok := b.PressedButton(); ok && btn == 0 {
		r := b.LayoutBounds() // as laid out: the give must not read itself
		if scale := tapGiveFor(r); scale != 1 {
			ox, oy := tapGiveHolds(b, r, scale)
			b.TransformOrigin(ox, oy).Scale(scale, scale)
		}
	}
	b.DrawOver(func(p *ui.Painter, r ui.Rect) {
		if !b.Valid() {
			// A frame that builds twice can paint the node with the last pass's closure: its
			// handle has expired, and the next build gives it a fresh one. No veil for that frame.
			return
		}
		if a := tapVeil(b.Pressed(), b.Hovered()); a > 0 {
			p.Fill(m.key(r), veilOf(veil, a), radius)
		}
	})
	return b
}

// tapDisabledOpacity is how a button that takes no press shows, everywhere.
const tapDisabledOpacity = 0.5

// tapButton makes b a button of the press language: do on a click, the veil
// and the give; or, disabled, faded at tapDisabledOpacity, read as
// unavailable by assistive technology, and deaf to the pointer.
func tapButton(b ui.Element, veil ui.Color, radius float32, disabled bool, do func()) ui.Element {
	return tapButtonIn(b, veil, radius, slop{}, disabled, do)
}

// tapButtonIn is tapButton for a key with its slop m (hit_slop.go): the press is the whole
// box's, the veil the key's.
func tapButtonIn(b ui.Element, veil ui.Color, radius float32, m slop, disabled bool, do func()) ui.Element {
	if disabled {
		return b.Disabled(true).DimDisabled(false).Opacity(tapDisabledOpacity)
	}
	return tapFeelIn(b.OnClick(do), veil, radius, m)
}

// tapPress is where the press now down came down, in the window as it is laid out, and whether
// one is down. The root sees every press on its way (view.go · ObserveInput), and the give
// reads it (tapGiveHolds).
var tapPress struct {
	x, y float32
	down bool
}

// tapPressCame is the root's observer for the give: ev's place is in the root's box, which
// stands at x, y of the window as it is laid out. A press no root told of (a view with no such
// root) is none here.
func tapPressCame(ev ui.InputEvent, x, y float32) {
	switch ev.Kind {
	case ui.InputPointerDown:
		tapPress.x, tapPress.y, tapPress.down = x+ev.X, y+ev.Y, true
	case ui.InputPointerUp:
		tapPress.down = false
	}
}

// tapGiveRim is how far inside the rim its give would leave a press still holds the element's
// edge: a finger rolls a little as it lifts.
const tapGiveRim = 3

// tapGiveHolds is the point of the pressed element b, in shares of its box r, that its give
// holds still: its middle, or along an axis the edge the press came down by. The toolkit clicks
// what the pointer lets go inside as it shows (ui · pointerUp), and a give about the middle
// takes the rim from under a press that came down on it: the key gave and did nothing, over 2
// points at each end of a wide one. The give stays the middle's where the press cannot be told
// on the box as it is laid out: no root told of it, or what is round the element shows it
// somewhere else (a pose, a canvas that zooms).
func tapGiveHolds(b ui.Element, r ui.Rect, scale float32) (float32, float32) {
	if !tapPress.down {
		return 0.5, 0.5
	}
	// Its own give moves its corner by no more than tapGiveMost.
	if x, y := b.LocalToWindow(0, 0); max(x-r.X, r.X-x, y-r.Y, r.Y-y) > tapGiveMost+0.5 {
		return 0.5, 0.5
	}
	return tapGiveHold(tapPress.x-r.X, r.W, scale), tapGiveHold(tapPress.y-r.Y, r.H, scale)
}

// tapGiveHold is tapGiveHolds along one axis: at is the press from the element's near edge,
// size the element's.
func tapGiveHold(at, size, scale float32) float32 {
	rim := size*(1-scale)/2 + tapGiveRim
	switch {
	case at < 0 || at > size:
		return 0.5
	case at < rim && at <= size/2:
		return 0
	case size-at < rim:
		return 1
	}
	return 0.5
}

// tapGiveMost is the most a press takes off an element, side to side: a button gives its 3%,
// a list row as wide as a column gives these few points, not a jump.
const tapGiveMost = 4

// tapGiveFor is the scale a press gives an element of bounds r (last frame's).
func tapGiveFor(r ui.Rect) float32 {
	if side := max(r.W, r.H); side > 0 {
		return 1 - min(1-tapPressScale, tapGiveMost/side)
	}
	return tapPressScale
}

// tapVeil is the veil's share of the ink for a press and a hover.
func tapVeil(pressed, hovered bool) float32 {
	switch {
	case pressed:
		return tapPressVeil
	case hovered:
		return tapHoverVeil
	}
	return 0
}

// veilOf is c at share a of its own opacity.
func veilOf(c ui.Color, a float32) ui.Color {
	v := c
	v.A = uint8(float32(c.A)*a + 0.5)
	return v
}
