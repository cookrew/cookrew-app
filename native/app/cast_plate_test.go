package app

import (
	"image/color"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The frame with no picture is a dark plate in every skin: its words and mark
// were the skin's ink, dark on dark in a light skin (console QA, 12-20).
func TestCastPlateWordsReadOnItsDarkGround(t *testing.T) {
	for _, skin := range []string{"", "sorbet"} {
		v := &castView{id: "c1", ended: true}
		img := ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(skin, false), "page", 600, 400) }, 600, 400, 1)
		best := 0.0
		b := img.Bounds()
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				r, g, bl, _ := img.At(x, y).RGBA()
				px := color.RGBA{uint8(r >> 8), uint8(g >> 8), uint8(bl >> 8), 0xff}
				if got := contrastOf(ui.RGB(px.R, px.G, px.B), p6PhosBg); got > best {
					best = got
				}
			}
		}
		if best < 4.5 {
			t.Fatalf("skin %q: the plate's words stand %.2f:1 on its ground, want 4.5:1", skin, best)
		}
	}
}

// A screen or a window is no browser, and every state the plate is asked for has words.
func TestCastPlateWordsNameWhatTheCardIs(t *testing.T) {
	if got := p6StatusWords("unavailable", false); got != "live browser view unavailable" {
		t.Fatalf("a page's plate says %q", got)
	}
	for url, screen := range map[string]bool{
		"screen://main":             true,
		"window://Simulator?id=103": true,
		"adb://default":             true,
		"vphone://myphone":          true,
		"cam://0":                   true,
		"https://example.com/":      false,
		"about:blank":               false,
	} {
		if got := isScreenCard(&Card{Kind: "browser", URL: url}); got != screen {
			t.Fatalf("%s: screen card = %v, want %v", url, got, screen)
		}
	}
	for state := range p6StatusText {
		if got := p6StatusWords(state, true); got == "" || got != p6StatusText[state] && len(got) >= len(p6StatusText[state]) {
			t.Fatalf("%s: a screen's plate says %q", state, got)
		}
	}
	if got := p6StatusWords("unavailable", true); got != "live view unavailable" {
		t.Fatalf("a screen's plate says %q", got)
	}
	mixed := &Card{Kind: "browser", URL: "https://a.test/", ActiveTabID: "t2", Tabs: []CardTab{{ID: "t1", URL: "https://a.test/"}, {ID: "t2", URL: "screen://main"}}}
	if !isScreenCard(mixed) {
		t.Fatal("a web card on its screen tab is not taken for a screen")
	}
	s := p3Store(t, StopWorkspaces)
	s.Workspace = &Workspace{Nodes: []Card{{ID: "scr", Kind: "browser", URL: "screen://main"}, {ID: "web", Kind: "browser", URL: "https://example.com/"}}}
	s.noCast = true
	if v := s.openCast("scr", "", nil); !v.screen {
		t.Fatal("a screen card's cast does not know it is a screen")
	}
	if v := s.openCast("web", "", nil); v.screen {
		t.Fatal("a web card's cast took itself for a screen")
	}
}
