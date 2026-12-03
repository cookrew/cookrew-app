package app

import (
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// GitChip.tsx: ref-p7-shots.mjs · git-chip — dark and on-cream, dirty with
// 2 ahead and 1 behind, then a clean main (change them together).
func TestP7ParityGitChip(t *testing.T) {
	RegisterFonts()
	k := InkOf("ink", false)
	git := &source.GitInfo{IsRepo: true, Branch: "feat/release-notes", Dirty: true, Ahead: 2, Behind: 1}
	clean := &source.GitInfo{IsRepo: true, Branch: "main"}
	got := ui.Render(func(c *ui.Context) {
		ui.Box(c).Fill().Background(k.Paper).Children(func() {
			ui.Column(c).Absolute().Left(40).Top(40).Gap(12).AlignItems(ui.Start).Children(func() {
				gitChip(c, k, git)
				gitChip(c, k, git, true)
				gitChip(c, k, clean)
				gitChip(c, k, clean, true)
			})
		})
	}, 1180, 760, 1)
	writePNG(t, "../parity/out/p7-git-chip.png", got)
	parityOnMac(t)
	want, err := readPNG("../parity/ref/p7-git-chip.png")
	if err != nil {
		t.Fatal(err)
	}
	crop := image.Rect(34, 34, 240, 150)
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	t.Logf("git-chip %v mean |Δ| %.2f / 255, %.1f%% off", crop, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("git chip drifted: mean %.2f, off %.1f%%", mean, off*100)
	}
}
