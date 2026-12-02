package app

import (
	"image"
	"testing"
)

// launch-section.tsx · Section: the sheet's two heads — a title and when its choices apply
// (↻ on next start, a moss ● right away) — each as its own band of P1's launch reference,
// so a head that drifts is not hidden in the sheet's average.
func TestLaunchSectionHeads(t *testing.T) {
	h := newP1Store(t, "launch", StopWorkspaces)
	h.s.refreshAccount()
	h.settle()
	h.s.openLaunchSettings()
	h.settle()
	h.shoot(p1Shot{"launch", image.Rect(380, 101, 800, 124), 4.5, 0.06}) // THIS COMPUTER · ↻ On next start
	h.shoot(p1Shot{"launch", image.Rect(380, 419, 800, 442), 4.5, 0.06}) // MAGPIE · ● Right away
}
