package app

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// Theme QA 12-06: the agent full view, the prompt, its toast and notes, the
// event toasts and the close confirmation drew fixed radii and soft drop
// shadows under POI. These files draw every corner through k.R and every drop
// shadow through k.drop, so a square, flat theme reaches all of them.
var themedChrome = []string{"prompt_box.go", "prompt_input.go", "full.go", "item.go", "event_toast.go", "confirm.go"}

func TestThemedChromeHasNoFixedCornersOrDrops(t *testing.T) {
	radius := regexp.MustCompile(`\.Radius\([0-9]`)
	drop := regexp.MustCompile(`\.Shadow\(`)
	for _, f := range themedChrome {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(src), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "//") {
				continue
			}
			if radius.MatchString(line) {
				t.Errorf("%s:%d draws a fixed radius; use k.R: %s", f, i+1, strings.TrimSpace(line))
			}
			if drop.MatchString(line) && strings.Count(line, ".Shadow(") > strings.Count(line, "k.shadow(") {
				t.Errorf("%s:%d draws a drop shadow the theme cannot drop: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}

func TestFlatThemeDropsShadowsAndPaperKeepsThem(t *testing.T) {
	if !InkOf("poi", false).flat() || !InkOf("poi", true).flat() {
		t.Fatal("POI is flat by day and at night")
	}
	if InkOf("ink", false).flat() || InkOf("ink", true).flat() {
		t.Fatal("Paper keeps its lifts")
	}
}

// Paper's primary fill keeps its ink: at night ink is light and on-gold dark,
// so swapping them repainted Paper's buttons and the send glyph.
func TestPaperPrimaryInkIsUnchanged(t *testing.T) {
	for _, night := range []bool{false, true} {
		if k := InkOf("ink", night); k.primaryInk() != k.Ink {
			t.Errorf("Paper night=%v: primary ink %v, want %v", night, k.primaryInk(), k.Ink)
		}
		if k := InkOf("poi", night); k.primaryInk() != k.OnGold {
			t.Errorf("POI night=%v: primary ink %v, want on-gold %v", night, k.primaryInk(), k.OnGold)
		}
	}
}

// A view draws its icons in its own theme, whatever another view drew before.
func TestGlyphCacheKeepsPaperSeparateFromPOI(t *testing.T) {
	paper, poi := InkOf("ink", false), InkOf("poi", false)
	colour := paper.Ink
	before := paper.glyphSVG("send", colour)
	if themed := poi.glyphSVG("send", colour); themed == before {
		t.Fatal("POI drew the Paper glyph")
	}
	if after := paper.glyphSVG("send", colour); after != before {
		t.Fatal("Paper did not get its own glyph after POI was drawn")
	}
}
