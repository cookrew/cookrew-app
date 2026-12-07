package app

import (
	"context"
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

// RemoteSwitchRow (use/RemoteSwitch.tsx) is a row of the ⋯ menu: "Allow
// remote control of this Mac", off. It is in the menu's own reference
// (parity/ref/d-more.png, ref-shell.mjs); this holds its band to the budget
// by itself, so the menu's average cannot hide it.
func TestP3ParityRemoteSwitch(t *testing.T) {
	s := shellParityStore(t)
	s.ctx = context.Background()
	s.moreOpen = true
	ui.Render(s.View, 1180, 760, 1)
	got := ui.Render(s.View, 1180, 760, 1)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "d-more.png"))
	if err != nil {
		t.Fatal(err)
	}
	row := image.Rect(905, 280, 1170, 310)
	sub := func(img image.Image) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(row)
	}
	mean, off, diff := compare(sub(got), sub(ref))
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	writePNG(t, filepath.Join(out, "p3-remote-switch-diff.png"), diff)
	t.Logf("remote-switch    %v mean |Δ| %.2f / 255, %.1f%% off", row, mean, off*100)
	if mean > 4.5 || off > .06 {
		t.Errorf("the remote switch row drifted from the renderer: mean %.2f, off %.1f%%", mean, off*100)
	}
}
