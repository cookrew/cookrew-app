package app

import (
	"strings"
	"testing"
)

func TestSquareGlyphs(t *testing.T) {
	src := `<svg><path d="M1 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="1" y="1" width="4" height="4" rx="2"/></svg>`
	got := squareGlyph(src)
	for _, want := range []string{`stroke-width="1.5"`, `stroke-linecap="butt"`, `stroke-linejoin="miter"`, `r="0"`} {
		if !strings.Contains(got, want) {
			t.Errorf("square glyph misses %s: %s", want, got)
		}
	}
	if strings.Contains(got, `round`) {
		t.Errorf("a round part survived: %s", got)
	}
}

func TestGlassCarriesTheMaterial(t *testing.T) {
	if vi := InkOf("glass", true).VI; vi == nil || vi.Chrome.Terminal != "glass" {
		t.Fatalf("Glass must ask the window for its material: %+v", vi)
	}
	if vi := InkOf("poi", false).VI; vi == nil || vi.Chrome.Terminal != "frame" {
		t.Fatalf("POI draws its own navy field, not glass: %+v", vi)
	}
}
