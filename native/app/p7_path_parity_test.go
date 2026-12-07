package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// PathBadge.tsx in HeaderMore's row: ref-p7-shots.mjs · path-badges (change them together).
func TestP7ParityPathBadges(t *testing.T) {
	RegisterFonts()
	defer func(f func() float64) { p7PathPulse = f }(p7PathPulse)
	p7PathPulse = func() float64 { return 0 } // the reference froze the pulse at its start
	k := InkOf("ink", false)
	ins := []p7PathInput{
		{origin: "https://192-168-2-40.0f3a9b2c7d.d.cookrew.dev", link: "live"},
		{origin: "https://my-mac.ts.net", link: "live"},
		{origin: "https://cookrew.dev", link: "live", relayed: true},
		{origin: "https://cookrew.dev", link: "live", relayed: true, plane: "TURN"},
		{origin: "https://cookrew.dev", link: "reconnecting"},
		{origin: "https://cookrew.dev", link: "failed"},
	}
	tops := []float32{42.5, 75, 107.5, 140, 172.5, 205} // where the page laid them
	got := ui.Render(func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Paper).Children(func() {
			for i, in := range ins {
				ui.Box(c).Absolute().Left(40).Top(tops[i]).Children(func() { p7PathPill(c, k, p7PathBadgeView(in)) })
			}
		})
	}, 1180, 760, 1)
	writePNG(t, "../parity/out/p7-path-badges.png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/p7-path-badges.png")
	if err != nil {
		t.Fatal(err)
	}
	crop := image.Rect(34, 36, 130, 232)
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	t.Logf("path-badges %v mean |Δ| %.2f / 255, %.1f%% off", crop, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("path badges drifted: mean %.2f, off %.1f%%", mean, off*100)
	}
}
