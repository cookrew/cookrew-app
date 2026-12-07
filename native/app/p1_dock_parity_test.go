package app

import (
	"context"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Dock.tsx over a page in full: the canvas is retired, so the dock is the bar that
// places GlobalPrompt's pill — here open on the page's owner (Checker), as the
// reference (d-item-browser.png, ref-p2.mjs itembrowser) shows it. The pill's band.
func TestP1ParityDock(t *testing.T) {
	fx := loadFixture(t)
	src := &accountSource{fx: fx}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	if raw, err := src.Workspace(ctx); err == nil {
		s.applyWorkspace(raw)
	}
	// The reference's desktop has an ear: the prompt draws the mic.
	s.pr.ear.asked, s.pr.ear.avail = true, true
	s.openItem("rr-browser")
	ui.Render(s.View, 1180, 760, 1)
	time.Sleep(200 * time.Millisecond * testSlow)
	for len(updates) > 0 {
		(<-updates)()
	}
	got := ui.Render(s.View, 1180, 760, 1)
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	writePNG(t, filepath.Join(out, "p1-dock.png"), got)
	parityOnMac(t)
	want, err := readPNG(filepath.Join("..", "parity", "ref", "d-item-browser.png"))
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	crop := image.Rect(100, 690, 1080, 750)
	mean, off, diff := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	writePNG(t, filepath.Join(out, "p1-dock-diff.png"), diff)
	t.Logf("%-10s %v mean |Δ| %.2f, %.1f%% off", "dock", crop, mean, off*100)
	if mean > 4.5 || off > 0.06 {
		t.Errorf("dock drifted from the renderer: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%)", mean, off*100)
	}
}
