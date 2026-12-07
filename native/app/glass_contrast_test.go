package app

import (
	"math"
	"testing"

	"github.com/egoist/mygo/ui"
)

// GLASS READS ON ANYTHING BEHIND IT (owner 12-07: Liquid Glass, colour from what is behind):
// the pane is a low tint over the material, so the body must read over a white wall as well as
// a black one. The material first tones the wall as macOS 27's regular glass does (measured
// from NSGlassEffectView: black to 54% and white to 100% in light mode, 15% and 51% in dark),
// then our tint lies over it: that is what the words sit on.
func TestGlassTextReadsOnAnyWall(t *testing.T) {
	wall := func(c ui.Color, low, high float64) ui.Color {
		tone := func(v uint8) uint8 { return uint8(math.Round(255 * (low + (high-low)*float64(v)/255))) }
		return ui.RGBA(tone(c.R), tone(c.G), tone(c.B), 255)
	}
	over := func(c ui.Color, backdrop ui.Color) ui.Color {
		a := float64(c.A) / 255
		return ui.RGBA(
			uint8(float64(c.R)*a+float64(backdrop.R)*(1-a)),
			uint8(float64(c.G)*a+float64(backdrop.G)*(1-a)),
			uint8(float64(c.B)*a+float64(backdrop.B)*(1-a)),
			255)
	}
	for _, night := range []bool{false, true} {
		k := InkOf("glass", night)
		low, high := 0.54, 1.0
		if night {
			low, high = 0.15, 0.51
		}
		for name, role := range map[string]string{"card": "card", "sheet": "sheet", "prompt": "prompt", "menu": "menu"} {
			s := k.VI.Surfaces[role]
			pane := tinted(k.Card, s.Tint)
			for wallName, backdrop := range map[string]ui.Color{"white": ui.RGB(255, 255, 255), "black": ui.RGB(0, 0, 0)} {
				ground := over(pane, wall(backdrop, low, high))
				if r := contrastOf(k.Ink, ground); r < 4.5 {
					t.Errorf("night=%v %s on %s: body %.1f:1 (%v on %v)", night, name, wallName, r, k.Ink, ground)
				}
				if r := contrastOf(k.Muted, ground); r < 3 {
					t.Errorf("night=%v %s on %s: metadata %.1f:1 (%v on %v)", night, name, wallName, r, k.Muted, ground)
				}
			}
		}
	}
}

// REDUCE TRANSPARENCY REACHES EVERY LAYER (owner, the brief's C): with the system asking for
// opaque surfaces, each of the theme's pane roles is the opaque card, not glass.
func TestReducedTransparencyMakesEveryPaneOpaque(t *testing.T) {
	k := InkOf("glass", true)
	k.Solid = true
	k.Clear = false
	for _, role := range []string{"card", "sheet", "prompt", "menu", "rail", "dock"} {
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Box(c).Absolute().Left(20).Top(20).Size(300, 160).Children(func() {
				k.Panel(ui.Box(c).Fill(), role)
			})
		}, 360, 220)
		tt.Frame()
		img := tt.Image()
		mid := img.RGBAAt(180, 100)
		if mid.A != 255 || !glassNear(mid.R, k.Card.R, 3) || !glassNear(mid.G, k.Card.G, 3) || !glassNear(mid.B, k.Card.B, 3) {
			t.Errorf("%s with Reduce Transparency is %v, want the opaque card %v", role, mid, k.Card)
		}
	}
}
