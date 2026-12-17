package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// A PHONE'S NAVIGATION MOVES (owner 12-17, L260: 「手机端完全还达不到专业app水准」, measured: every
// view cut in one frame). An agent or an artifact opened in full comes in from the right as a
// pushed page does and goes back out to the right; a station behind the tabs (the chat, the bench,
// the shelf) eases in. Transforms and opacity only, which the GPU runs without building the view
// again; nothing moves where the system asks for less motion (ui: ReduceMotion). A desk keeps its
// views as they were.

var (
	// phonePush is a page pushed: 48 in from the right, from clear, in 240 ms; out the same way.
	phonePush = ui.ElementTransition{Duration: 240 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1),
		Enter: &ui.Motion{X: 48, Opacity: 0}, Exit: &ui.Motion{X: 48, Opacity: 0},
		ExitDuration: 180 * time.Millisecond, ExitEase: ui.CubicBezier(0.4, 0, 1, 1)}
	// phoneStation is a station behind the tabs coming in: 6 up, from clear, in 180 ms.
	phoneStation = ui.ElementTransition{Duration: 180 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1),
		Enter: &ui.Motion{Y: 6, Opacity: 0}}
)

// phonePage draws body as a pushed page on a phone (w ≤ p6NarrowW), w × h at the stage's corner;
// on a desk it draws body as it is. key is the page's: the same key keeps the page (an agent paged
// to another by a swipe is not pushed again), another pushes anew.
func phonePage(c *ui.Context, key string, w, h float64, body func()) {
	if w > p6NarrowW {
		body()
		return
	}
	ui.Box(c.Key(key)).Absolute().Left(0).Top(0).Size(float32(w), float32(h)).Transition(phonePush).Children(body)
}
