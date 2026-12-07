package app

import (
	"image"
	"image/draw"
	"path/filepath"
	"testing"
)

// The skins' grounds against Chrome drawing skin-look.ts's own layers
// (parity/oracle/skin-ground.mjs → parity/ref/skin-<id>-<scheme>.png): the
// paper, the texture over it, a 640×400 page at 1×.
//
//	go test ./app -run SkinGroundParity -v
func TestSkinGroundParity(t *testing.T) {
	const W, H = 640, 400
	// Budgets by name where one needs its own; the rest share the default below.
	budget := map[string][2]float64{
		// Glass's fourteen out-of-focus lights are radial glows at up to 0.28 alpha, twice the
		// brightest any other ground lays: MyGo's gradient ramps each a little off Chrome's
		// inside the disc (1.86 on 2026-12-04, every disc in place, no pixel off by 32).
		"glass-night": {2.2, 0.001},
	}
	for id, look := range skinLooks {
		for _, scheme := range []string{"day", "night"} {
			if scheme == "day" && look.Light == nil || scheme == "night" && look.Dark == nil {
				continue
			}
			name := id + "-" + scheme
			parityOnMac(t)
			ref, err := readPNG(filepath.Join("..", "parity", "ref", "skin-"+name+".png"))
			if err != nil {
				t.Fatalf("%s: %v (node native/parity/oracle/skin-ground.mjs)", name, err)
			}
			got := image.NewRGBA(image.Rect(0, 0, W, H))
			paper := ParseColor(skinPaletteOf(id, scheme == "night").Paper)
			draw.Draw(got, got.Bounds(), image.NewUniform(nrgba(paper)), image.Point{}, draw.Src)
			tex := drawGround(groundKey{id: id, night: scheme == "night", w: W, h: H, scale: 1, vmaxDIP: W})
			draw.Draw(got, got.Bounds(), tex, image.Point{}, draw.Over)
			writePNG(t, filepath.Join("..", "parity", "out", "skin-"+name+".png"), got)
			mean, off, diff := compare(got, ref)
			writePNG(t, filepath.Join("..", "parity", "out", "skin-"+name+"-diff.png"), diff)
			t.Logf("%-18s mean |Δ| %.2f / 255, %.2f%% of pixels off by more than 32", name, mean, off*100)
			// Every ground measured under 1/255 on 2026-12-01 (phosphor's scan lines the most, 0.96).
			b, ok := budget[name]
			if !ok {
				b = [2]float64{1.2, 0.001}
			}
			if mean > b[0] || off > b[1] {
				t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.2f%% (budget %.2f%%)", name, mean, b[0], off*100, b[1]*100)
			}
		}
	}
}
