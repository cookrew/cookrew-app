package app

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// accountToasts is AccountToasts.tsx's .cr-acct-toasts: newest first, at most
// three, 14 from the window's bottom-left corner, 340 across, 6 apart. Each is
// .cr-acct-toast — the card's cream in a 2px line with the 3/3 hard shadow,
// 8/10 in, the body face at 12.5/1.4 — and the two that are consequences
// (revoked, not-me) wear a 4px rose edge on the left.
func (s *Store) accountToasts(c *ui.Context, k Ink, w float32) {
	a := &s.account
	for len(a.toasts) > 0 && time.Until(a.toasts[len(a.toasts)-1].expires) <= 0 {
		a.toasts = a.toasts[:len(a.toasts)-1]
	}
	if len(a.toasts) == 0 || a.status.Locked {
		steadyGap(c)
		return
	}
	c.After(time.Until(a.toasts[len(a.toasts)-1].expires))
	width := min(float32(340), w-28)
	ui.Column(c).Absolute().Left(14).Bottom(14).Width(width).Gap(6).ZIndex(60).HitTest(p6NoHit). /* pointer-events: none */ Children(func() {
		for _, toast := range a.toasts {
			edge := float32(2)
			if toast.Kind == "revoked" || toast.Kind == "not-me" {
				edge = 4
			}
			// The line is drawn inside the box (an inset), so the padding carries it.
			ui.Box(c).Width(width).Padding(10, 12, 10, 10+edge).Background(k.Card).
				InsetShadow(0, 0, 0, 2, k.Rule).Shadow(3, 3, 0, 0, k.shadow(k.Rule)).Label(toast.Sentence).Children(func() {
				if edge == 4 {
					ui.Box(c).Absolute().Left(0).Top(0).Bottom(0).Width(4).Background(routeRose)
				}
				ui.Text(c, toast.Sentence).Font(Sans).FontSize(12.5).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(width - 22 - edge)
			})
		}
	})
}
