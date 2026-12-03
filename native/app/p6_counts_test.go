package app

import (
	"image"
	"path/filepath"
	"testing"
)

// TestP6HeadCountsParity is page-parts.tsx · Counts in the crew's head
// (.zv-grp .zv-tot), against two pictures of Chrome at two camera scales: the
// card frame at 1180×760 (parity/ref/p4-cardpages.png, S 0.9897, where the
// glyphs' raster was fitted) and the agents stop at 1040×700
// (parity/ref/p6-head-counts-1040.png, S 0.869, other fractions), and held out
// from the fit the agents stop at 1320×820 (p6-head-counts-1320.png, S 1);
// shot from the same fixture, asking the page for .zv-tot's rect
// (/tmp scratch tot3.mjs). The counts' own box only.
func TestP6HeadCountsParity(t *testing.T) {
	t.Run("1180", func(t *testing.T) {
		s, settle := p2Store(t)
		s.card = "rr-planner"
		got := p4Draw(t, s, settle, "cardpages", image.Rect(395, 310, 759, 652))
		parityOnMac(t)
		ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-cardpages.png"))
		if err != nil {
			t.Fatal(err)
		}
		counts := image.Rect(229, 181, 293, 201) // .zv-tot (229.44, 181.81) 62.88 × 18.80
		m, o, _ := compare(p4Crop(got, counts), p4Crop(ref, counts))
		t.Logf("Counts at S 0.9897: mean %.2f, %.1f%% off", m, o*100)
		if m > 4.5 || o > 0.06 {
			t.Errorf("Counts drifted from the renderer: mean %.2f, off %.1f%%", m, o*100)
		}
	})
	t.Run("1040", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		// .zv-tot (203.41, 178.94) 55.21 × 16.51
		p6Draw(t, s, settle, "head-counts-1040", 1040, 700, image.Rect(203, 178, 259, 196), 4.5, 0.06)
	})
	// Held out: the glyphs' raster offset was fitted on the two above; here S is 1 on other fractions.
	t.Run("1320", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		// .zv-tot (295.69, 209.5) 63.53 × 19
		p6Draw(t, s, settle, "head-counts-1320", 1320, 820, image.Rect(295, 209, 360, 229), 4.5, 0.06)
	})
}
