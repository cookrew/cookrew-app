package app

import (
	"image"
	"image/color"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Porcelain Deck on a phone (skin_porcelain.go): the crew stands on warm
// porcelain, an agent in full is a white hairline card, and the one solid pill
// is black with a white word (turned over at night).
//
//	go test ./app -run Porcelain -v     (frames in parity/out/porcelain-*.png)
func TestPorcelainPhone(t *testing.T) {
	near := func(c color.Color, hex string, tol int) bool {
		r, g, b, _ := c.RGBA()
		want := ParseColor(hex)
		wr, wg, wb, _ := nrgba(want).RGBA()
		d := func(a, b uint32) int { x := int(a>>8) - int(b>>8); return max(x, -x) }
		return d(r, wr) <= tol && d(g, wg) <= tol && d(b, wb) <= tol
	}
	draw := func(t *testing.T, name string, open string) *image.RGBA {
		s, settle := p6Store(t, StopAgents)
		s.Skin = "porcelain"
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
		writePNG(t, filepath.Join(out, "porcelain-"+name+".png"), got)
		return got
	}

	t.Run("crew on porcelain", func(t *testing.T) {
		got := draw(t, "phone-crew", "")
		canvas := 0
		for x := 4; x < 386; x += 11 {
			if near(got.At(x, 760), "#F7F5F0", 6) {
				canvas++
			}
		}
		if canvas < 20 {
			t.Errorf("the ground under the crew is not the porcelain canvas: %d of 35 samples", canvas)
		}
	})

	t.Run("an agent in full is a white card", func(t *testing.T) {
		got := draw(t, "phone-full", "rr-reviewer")
		white := 0
		for y := 70; y < 100; y += 3 {
			if near(got.At(130, y), "#FFFFFF", 3) {
				white++
			}
		}
		if white < 6 {
			t.Errorf("the agent's sheet is not the white card (%d of 10 samples white)", white)
		}
	})

	t.Run("black pill by day, turned over at night; the lit stop is a well", func(t *testing.T) {
		day := InkOf("porcelain", false)
		if day.Gold != ParseColor(porcelainPrimary) || day.OnGold != ParseColor("#FFFFFF") {
			t.Errorf("day pill %v on %v, want black with white", day.Gold, day.OnGold)
		}
		if day.Paper != ParseColor("#F7F5F0") || day.Card != ParseColor("#FFFFFF") || day.Ink != ParseColor(porcelainPrimary) {
			t.Errorf("day canvas %v card %v ink %v", day.Paper, day.Card, day.Ink)
		}
		night := InkOf("porcelain", true)
		if night.Gold != ParseColor("#F4F2ED") || night.OnGold != ParseColor("#161513") {
			t.Errorf("night pill %v on %v, want porcelain ink with a dark word", night.Gold, night.OnGold)
		}
		if bg, fg := day.stopColors(true); bg != ParseColor("#EFEDE8") || fg != day.Ink {
			t.Errorf("lit stop %v on %v, want ink in the well", fg, bg)
		}
		if ground, edge := day.replyBubble(); ground != ParseColor("#ECEAE5") || edge != 0 {
			t.Errorf("reply bubble %v edge %v, want the soft grey with no border", ground, edge)
		}
		if day.sheetRadius() != porcelainCardRadius || day.face() != facePorcelain {
			t.Errorf("sheet corner %v face %q", day.sheetRadius(), day.face())
		}
		if other := InkOf("ink", false); other.porcelainFills() != other {
			t.Error("porcelainFills changed a skin that is not Porcelain Deck")
		}
	})
}
