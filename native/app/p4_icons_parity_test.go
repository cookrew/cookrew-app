package app

import (
	"fmt"
	"image"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// p4IconNames is every name icons.tsx's CrIconName lists, in its order: the
// same list ref-p4.mjs · icons lays out, so cell i is the same icon on both.
func p4IconNames(t *testing.T) []string {
	t.Helper()
	src, err := os.ReadFile(filepath.Join("..", "..", "src", "renderer", "src", "icons.tsx"))
	if err != nil {
		t.Fatal(err)
	}
	s := string(src)
	start := strings.Index(s, "export type CrIconName")
	end := start + strings.Index(s[start:], "\n\n")
	var names []string
	for _, m := range regexp.MustCompile(`\|\s*'([a-z-]+)'`).FindAllStringSubmatch(s[start:end], -1) {
		names = append(names, m[1])
	}
	return names
}

var p4IconSizes = []float32{11, 14, 16, 34}

// TestP4IconsParity is icons.tsx: every CrIcon at the sizes the CSS gives it
// (11, 14, 16, 34), ink on card, against parity/ref/p4-icons.png. Each size
// row is held to the budget; each icon's own score is logged.
func TestP4IconsParity(t *testing.T) {
	RegisterFonts()
	k := InkOf("ink", false)
	names := p4IconNames(t)
	if len(names) < 40 {
		t.Fatalf("read only %d icon names", len(names))
	}
	cell := func(si, i int, size float32) (int, int) {
		off := (40 - int(size)) / 2
		return (i%25)*40 + off, (si*2+i/25)*40 + off
	}
	view := func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Card).Children(func() {
			for si, size := range p4IconSizes {
				for i, n := range names {
					x, y := cell(si, i, size)
					At(CrGlyph(c, n, k.Ink, size), float64(x), float64(y))
				}
			}
		})
	}
	tester := ui.NewTester(view, 1000, 320)
	tester.Frame()
	got := tester.Image()
	for si, size := range p4IconSizes {
		band := image.Rect(0, si*80, 1000, si*80+80)
		p4Compare(t, got, fmt.Sprintf("icons-%g", size), "p4-icons.png", band, band, 4.5, 0.06)
	}
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-icons.png"))
	if err != nil {
		t.Fatal(err)
	}
	type score struct {
		name      string
		mean, off float64
	}
	var worst []score
	for si, size := range p4IconSizes {
		for i, n := range names {
			x, y := cell(si, i, size)
			r := image.Rect(x-1, y-1, x+int(size)+1, y+int(size)+1)
			m, o, _ := compare(p4Crop(got, r), p4Crop(ref, r))
			worst = append(worst, score{fmt.Sprintf("%s@%g", n, size), m, o})
			// Logged, not asserted: on a box of nothing but edges the score is
			// where a 1× SVG raster puts its anti-aliasing (fork at 16, 1.7px
			// circles, is 8.3% off with the same shape and the same total ink;
			// 4× supersampling would bring it to 3.4%, which needs the window's
			// scale, and MyGo does not give it to a view).
		}
	}
	sort.Slice(worst, func(i, j int) bool { return worst[i].mean > worst[j].mean })
	t.Logf("worst icons by mean: %v", worst[:6])
	sort.Slice(worst, func(i, j int) bool { return worst[i].off > worst[j].off })
	t.Logf("worst icons by off: %v", worst[:4])
}
