package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// The focused title's F5b marquee (agent-roster.css · .cr-ckpt-title-text.marquee):
// the outer span clips with no ellipsis, the inner one travels its overflow
// over 6s, linear, alternating. With reduced motion it stays still and the
// clip's ellipsis gives the static fallback.

const p1MarqueePeriod = 6.0 // seconds, one way

// p1MarqueeShift is how far the title travels at t seconds into the animation.
func p1MarqueeShift(over float32, t float64) float32 {
	if over <= 0 {
		return 0
	}
	p := math.Mod(t, 2*p1MarqueePeriod) / p1MarqueePeriod
	if p > 1 {
		p = 2 - p // alternate
	}
	return float32(p) * over
}

// p1MarqueeTitle draws title in a w-wide clip; moving asks for the next frame
// while the tag is on screen (the caller says so).
func (s *Store) p1MarqueeTitle(c *ui.Context, k Ink, title string, w float32, moving bool) {
	span := ui.Span{Text: title, Font: k.mono(), Size: 12.5, Weight: 600, Color: k.Ink}
	natural, _ := c.MeasureText(0, span)
	over := natural - w
	if over <= 0 || c.Preferences().ReduceMotion {
		ui.Text(c, title).Font(k.mono()).FontSize(12.5).FontWeight(600).TextColor(k.Ink).SingleLine().Width(w)
		return
	}
	at := s.deep.marqueeAt
	if at == nil {
		since := s.deep.tagSince
		at = func() float64 { return float64(time.Now().UnixMilli()-since) / 1000 }
	}
	shift := p1MarqueeShift(over, at())
	ui.Box(c).Width(w).Clip().Children(func() {
		ui.Text(c, title).Font(k.mono()).FontSize(12.5).FontWeight(600).TextColor(k.Ink).NoWrap().Translate(-shift, 0)
	})
	if moving && s.deep.marqueeAt == nil {
		c.After(40 * time.Millisecond)
	}
}
