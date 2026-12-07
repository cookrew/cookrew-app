package app

import (
	"image/color"
	"testing"

	"github.com/egoist/mygo/ui"
)

// THE CO IS BLACK OR WHITE (owner 12-07): on every skin, light and dark, the
// mark at the front of the bar is drawn in black or in white, never in a
// theme's accent (POI's gold was).

func TestBarMarkIsBlackOrWhite(t *testing.T) {
	skins := []string{"", "poi"}
	for id := range skinLooks {
		skins = append(skins, id)
	}
	for _, skin := range skins {
		for _, dark := range []bool{false, true} {
			s := winCaptionStore(t, nil)
			s.Skin = skin
			tt := ui.NewTester(s.View, 1180, 200)
			tt.SetDark(dark)
			tt.Frame()
			img := tt.Image()
			sx := float64(img.Bounds().Dx()) / 1180
			bg := img.RGBAAt(int(4*sx), int(4*sx))
			// The mark's box (p7BarMark: 20×25 at 16, 11.5): its strongest pixel is the ink.
			var ink color.RGBA
			best := -1
			for y := int(12 * sx); y < int(36*sx); y++ {
				for x := int(16 * sx); x < int(36*sx); x++ {
					p := img.RGBAAt(x, y)
					if d := dist(p, bg); d > best {
						best, ink = d, p
					}
				}
			}
			if best < 60 {
				t.Fatalf("skin %q dark=%v: no mark on the bar (bg %v)", skin, dark, bg)
			}
			if dist(ink, color.RGBA{}) > 24 && dist(ink, color.RGBA{255, 255, 255, 255}) > 24 {
				t.Fatalf("skin %q dark=%v: the mark is %v on %v, want black or white", skin, dark, ink, bg)
			}
		}
	}
}

func dist(a, b color.RGBA) int {
	d := func(x, y uint8) int {
		if x > y {
			return int(x - y)
		}
		return int(y - x)
	}
	return max(d(a.R, b.R), d(a.G, b.G), d(a.B, b.B))
}
