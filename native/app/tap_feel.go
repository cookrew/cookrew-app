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
	scale := float32(1)
	if btn, ok := b.PressedButton(); ok && btn == 0 {
		scale = tapGiveFor(b.LayoutBounds()) // as laid out: the give must not read itself
	}
	if scale != 1 {
		b.TransformOrigin(0.5, 0.5).Scale(scale, scale)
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
