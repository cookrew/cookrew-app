package app

import (
	"image"
	"image/color"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Pixel Bloom on a phone (skin_bloom.go): the crew stands on the pink-to-mint
// wallpaper, and an agent in full is the one slate card, read in light ink.
//
//	go test ./app -run Bloom -v     (frames in parity/out/bloom-*.png)
func TestBloomPhone(t *testing.T) {
	near := func(c color.Color, hex string, tol int) bool {
		r, g, b, _ := c.RGBA()
		want := ParseColor(hex)
		wr, wg, wb, _ := nrgba(want).RGBA()
		d := func(a, b uint32) int { x := int(a>>8) - int(b>>8); return max(x, -x) }
		return d(r, wr) <= tol && d(g, wg) <= tol && d(b, wb) <= tol
	}
	draw := func(t *testing.T, name string, open string) *image.RGBA {
		s, settle := p6Store(t, StopAgents)
		s.Skin = "bloom"
		if open != "" {
			s.openFull(open)
		}
		view := ui.NewTester(s.View, 390, 844)
		view.Frame()
		time.Sleep(50 * testSlow * time.Millisecond)
		settle()
		view.Frame()
		got := view.Image()
		out := filepath.Join("..", "parity", "out")
		os.MkdirAll(out, 0o755)
		writePNG(t, filepath.Join(out, "bloom-"+name+".png"), got)
		return got
	}

	t.Run("crew on the wallpaper", func(t *testing.T) {
		got := draw(t, "phone-crew", "")
		// The ground near the foot is the wallpaper: pink or mint, nothing else.
		pinkOrMint := 0
		for x := 4; x < 386; x += 11 {
			c := got.At(x, 760)
			if near(c, bloomPink, 14) || near(c, bloomMint, 14) {
				pinkOrMint++
			}
		}
		if pinkOrMint < 30 {
			t.Errorf("the ground under the crew is not the wallpaper: %d of 35 samples pink or mint", pinkOrMint)
		}
	})

	t.Run("an agent in full is the slate card", func(t *testing.T) {
		got := draw(t, "phone-full", "rr-reviewer")
		// The sheet's head band, past the face and short of the tools: the slate.
		slate := 0
		for y := 70; y < 100; y += 3 {
			if near(got.At(130, y), "#1E2A33", 6) {
				slate++
			}
		}
		if slate < 6 {
			t.Errorf("the agent's sheet is not the slate card (%d of 10 samples slate)", slate)
		}
	})

	t.Run("slate ink is light and pink fills carry Ink", func(t *testing.T) {
		k := InkOf("bloom", false)
		sl := k.Slate()
		if !sl.Dark || sl.Card != ParseColor("#1E2A33") || sl.Ink != ParseColor("#F2F5F7") {
			t.Errorf("Slate: dark %v card %v ink %v", sl.Dark, sl.Card, sl.Ink)
		}
		if k.Ink != ParseColor(bloomPrimary) || k.Paper != ParseColor(bloomPink) {
			t.Errorf("the wallpaper's ink %v paper %v", k.Ink, k.Paper)
		}
		if n := InkOf("bloom", true); n.OnGold != ParseColor(bloomPrimary) {
			t.Errorf("at night a pink fill carries %v, want Ink", n.OnGold)
		}
		if other := InkOf("ink", false); other.Slate() != other {
			t.Error("Slate changed a skin that is not Pixel Bloom")
		}
		if !strings.Contains(bloomWallpaper(false).Image, "slice") {
			t.Error("the wallpaper must keep its cells square (slice)")
		}
	})
}
