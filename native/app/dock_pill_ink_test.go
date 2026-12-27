package app

import (
	"sort"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The pill at the box's left is a card in every look: its icons are drawn in an ink that is
// seen on it, by day and by night, in every skin. A theme whose strip is a dark band drew
// them in the strip's light ink: on Glass by day, white on the white card.
func TestThePillsIconsStandOffTheirCardInEverySkin(t *testing.T) {
	var ids []string
	for id := range skins {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		for _, night := range []bool{false, true} {
			k := InkOf(id, night)
			_, ink := k.dockIconColors(false, true)
			for name, ground := range map[string]ui.Color{"card": k.Card, "second paper": k.Paper2} {
				if r := contrastOf(ink, ground); r < 4.5 {
					t.Errorf("%s (night %v): the pill's icons are %.2f:1 on its %s (%v on %v)", id, night, r, name, ink, ground)
				}
			}
			// The folded capsule of a dark strip keeps the strip's ink on the strip's band.
			if _, on := k.dockIconColors(false, false); k.darkStrip() && contrastOf(on, k.stripBG()) < 4.5 {
				t.Errorf("%s (night %v): the folded capsule's icons are %.2f:1 on the strip", id, night, contrastOf(on, k.stripBG()))
			}
		}
	}
}

// Wearing Glass by day, the pill's two icons are seen on every way in: the picture drawn in
// each stands off the ground beside it.
func TestThePillsIconsAreSeenInGlassByDayOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		for _, s := range []*Store{sw.win, sw.s} {
			s.Skin, s.SchemeAuto = "glass", true
		}
		sw.tt.SetDark(false)
		sw.settle()
		img := sw.tt.Image()
		scale := float32(img.Bounds().Dx()) / float32(sw.w)
		at := func(x, y float32) ui.Color {
			p := img.RGBAAt(int(x*scale), int(y*scale))
			return ui.RGB(p.R, p.G, p.B)
		}
		for _, name := range []string{"Agents, ", "Artifacts, "} {
			r := pressAt(t, sw.tt, name)
			// The ground is the round's edge, beside the picture; the picture is its middle.
			ground := at(r.X+3, r.Y+r.H/2)
			best := 1.0
			for y := r.Y + r.H/2 - 8; y <= r.Y+r.H/2+8; y++ {
				for x := r.X + r.W/2 - 8; x <= r.X+r.W/2+8; x++ {
					best = max(best, contrastOf(at(x, y), ground))
				}
			}
			if best < 4.5 {
				t.Errorf("%q: its picture is %.2f:1 on the pill (ground %v)", name, best, ground)
			}
		}
	})
}
