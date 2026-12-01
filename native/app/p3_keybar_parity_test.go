package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// RemoteKeyBar (RemoteKeyBar.tsx, styles.css · .remote-keybar), the phone's
// input box over its keyboard, mounted on its own over paper at the window's
// foot. Data: ref-p3-shots.mjs · keybar-rest / keybar-composing.
func TestP3ParityKeyBar(t *testing.T) {
	for _, tc := range []struct{ name, composition, typed string }{
		{"keybar-rest", "", ""},
		{"keybar-composing", "Hello wor", "Hello "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			view := func(c *ui.Context) {
				RegisterFonts()
				ui.Box(c).Size(1180, 760).Background(ui.Hex("#f4efe4")).Children(func() {
					ui.Box(c).Absolute().Left(0).Top(713).Children(func() {
						remoteKeyBar(c, InkOf("ink", false), 1180, tc.composition, tc.typed, "text", nil, keyBarActs{})
					})
				})
			}
			// The band, then its words and its buttons each alone (the band's average would hide them).
			p3ShotOf(t, tc.name, view, image.Rect(0, 708, 1180, 760), 4.5, .06)
			p3ShotOf(t, tc.name, view, image.Rect(4, 712, 200, 760), 4.5, .06)
			p3ShotOf(t, tc.name, view, image.Rect(950, 716, 1176, 758), 4.5, .06)
		})
	}
}
