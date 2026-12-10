package app

import (
	"math"
	"runtime"
	"time"

	"github.com/egoist/mygo/ui"
)

// chatBounce is the feed's elastic edge (owner 12-10: 「群聊区域上下滚动要支持，就算正好占住全屏也要
// 有个动效」): scrolling on past the top or the foot — or at all, when the talk exactly fills
// the feed and nothing scrolls — pulls the messages along a rubber band, and they spring back
// once the scrolling stops, as a Mac's and an iPhone's lists do. MyGo stops a wheel or a touchpad
// dead at the ends, and a finger too where the content fits (touch.go · canOverscroll).
type chatBounce struct {
	// raw is how far the scrolling went past an end: + past the foot, - past the top.
	raw float32
	// fresh is set by input the frame has not seen yet; last is the frame that saw it.
	fresh bool
	last  time.Time
	// fling tells raw came from a fling's momentum; spent drops the rest of that fling once
	// the band let go, so a long fling bounces once instead of holding the messages out.
	fling, spent bool
	// shown is where the band put the messages in the last frame.
	shown float32
}

const (
	// chatBounceRest is how long the band holds after the last scroll before it lets go:
	// a touchpad sends a scroll every few milliseconds while the fingers move.
	chatBounceRest = 140 * time.Millisecond
	// chatBounceNotch is how far one notch of a mouse wheel pulls past an end.
	chatBounceNotch = 40
	// chatBounceFling caps how far a fling's momentum carries past an end.
	chatBounceFling = 180
	// chatBounceDim is the band's length: the messages go less and less far, never this far.
	chatBounceDim = 640
)

// chatBounceTake is the feed's HandleInput: it takes the vertical scrolling the feed cannot
// follow (at an end, or with nothing to scroll), and leaves the rest to the scroll container.
func (s *Store) chatBounceTake(ev ui.InputEvent) bool {
	if ev.Kind != ui.InputScroll || ev.DY == 0 || ev.Mods&(ui.Shift|ui.Ctrl|ui.Cmd|ui.Alt) != 0 ||
		math.Abs(float64(ev.DX)) > math.Abs(float64(ev.DY)) {
		return false
	}
	b, sc := &s.chatBounce, &s.chatScroll
	fits := sc.MaxY < 0.5
	if !fits && chatTouchBounces() {
		return false // the phone's own overscroll bounces content that scrolls
	}
	d := ev.DY
	if !ev.Momentum {
		b.spent = false
	} else if b.spent {
		return !chatCanScroll(sc, d) // the rest of a fling that already bounced
	}
	if b.raw != 0 {
		// Back toward rest first; past it, the messages are where they belong.
		if n := b.raw + d; n*b.raw > 0 {
			b.raw, b.fresh = n, true
			return true
		}
		b.raw, b.fresh = 0, true
		return true
	}
	if chatCanScroll(sc, d) {
		return false
	}
	switch {
	case ev.Momentum:
		d = float32(math.Copysign(math.Min(math.Abs(float64(d))*0.6, chatBounceFling), float64(d)))
	case !ev.Precise:
		d = float32(math.Copysign(chatBounceNotch, float64(d)))
	}
	b.raw, b.fresh, b.fling = d, true, ev.Momentum
	return true
}

// chatCanScroll reports whether the feed moves for a scroll of d.
func chatCanScroll(sc *ui.ScrollState, d float32) bool {
	if d < 0 {
		return sc.Y > 0.5
	}
	return sc.Y < sc.MaxY-0.5
}

// chatTouchBounces reports whether the system's own lists bounce under a finger (MyGo's
// overscroll on iOS and Android), which the feed leaves alone where its content scrolls.
func chatTouchBounces() bool { return runtime.GOOS == "ios" || runtime.GOOS == "android" }

// chatBounceShift is where the band puts the messages this frame: up past the foot, down past
// the top; it follows the scrolling closely and springs back to rest once it stops.
func (s *Store) chatBounceShift(c *ui.Context, body ui.Element) float32 {
	b := &s.chatBounce
	now := c.Now()
	if b.fresh {
		b.fresh, b.last = false, now
	}
	if b.raw != 0 && now.Sub(b.last) >= chatBounceRest {
		b.spent = b.fling
		b.raw, b.fling = 0, false
	}
	target := -ui.Rubberband(b.raw, 0, 0, chatBounceDim)
	a := ui.Animation{Spring: ui.SpringOptions{Duration: 450 * time.Millisecond}}
	if b.raw != 0 {
		a = ui.Animation{Duration: 90 * time.Millisecond, Ease: ui.EaseOut}
		c.After(chatBounceRest)
	}
	b.shown = body.AnimateTo("chat-bounce", target, a)
	return b.shown
}
