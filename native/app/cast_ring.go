package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// A finger's tap on a computer's screen is seen where it fell. The picture that answers it comes
// a round trip later, a second on the relay, and until then nothing said the tap was taken. A
// ring stands there for a third of a second, on the point the machine was told: with the picture
// brought nearer or slid it goes along.
//
// A computer's screen only. A web page and a phone's screen change when a picture does and never
// before: the owner's rule (2026-11-30). Nothing of the picture moves here either. A mouse has
// its pointer, and a finger held still its tick and its menu: neither has a ring.

const (
	ringFor  = 320 * time.Millisecond
	ringFrom = 16 // across, as it lands and as it goes
	ringTo   = 40
)

// tapRing is the last tap told to the machine.
type tapRing struct {
	part spot // of the frame's width and height: the next frame can be of another size
	at   time.Time
}

// rang notes a tap the machine takes; one it does not (view only, a line away) is no tap.
func (v *castView) rang(c *ui.Context, frame spot) {
	if v.isComputer() && v.device.Input && v.canDrive() && !v.resuming && v.frameW > 0 && v.frameH > 0 {
		v.ring = tapRing{part: spot{frame.x / float64(v.frameW), frame.y / float64(v.frameH)}, at: c.Now()}
		c.Invalidate() // the picture was laid out before the fingers were read
	}
}

// drawRing draws it over the picture, which stands at fx, fy (fw by fh).
func (v *castView) drawRing(c *ui.Context, fx, fy, fw, fh float32) {
	gone := c.Now().Sub(v.ring.at)
	if v.ring.at.IsZero() || gone >= ringFor {
		steadyGap(c)
		return
	}
	across, seen := float32(ringTo), float32(1)
	if c.Preferences().ReduceMotion {
		across = (ringFrom + ringTo) / 2 // it stands and is gone: nothing grows or fades
		c.After(ringFor - gone)
	} else {
		t := float32(gone) / float32(ringFor)
		out := 1 - (1-t)*(1-t) // quick off the finger, slower at its edge
		across, seen = ringFrom+(ringTo-ringFrom)*out, 1-t*t
		c.Invalidate()
	}
	x := fx + fw*float32(v.ring.part.x)
	y := fy + fh*float32(v.ring.part.y)
	// White on a dark line, about a grey that is neither: it is seen on a light window and on a dark one.
	At(ui.Box(c).Size(across, across).Radius(across/2).Background(ui.RGBA(120, 120, 128, .32)).Border(2.5, ui.RGBA(255, 255, 255, .95)). // round: a finger's mark over another screen, not app chrome
																		Shadow(0, 0, 0, 1.5, ui.RGBA(0, 0, 0, .65)).Opacity(seen).HitTest(p6NoHit), float64(x-across/2), float64(y-across/2)) // round: its dark line, which every theme keeps
}
