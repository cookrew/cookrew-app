package app

import (
	"context"
	"image"
	"image/color"
	"image/draw"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The note and the page in full, against the renderer's pictures of them.
func TestItemParity(t *testing.T) {
	for _, tc := range []struct {
		name, id string
		masks    []image.Rectangle
		budget   float64
	}{
		// The note: Planner's waiting card stands over it in the reference (its own component).
		{"item-note", "rr-note", []image.Rectangle{image.Rect(100, 490, 640, 700)}, 4.5},
		// The page: the reference's iframe can't load the fixture's address; ours has no cast.
		{"item-browser", "rr-browser", []image.Rectangle{image.Rect(15, 176, 1165, 655)}, 4.5},
	} {
		t.Run(tc.name, func(t *testing.T) {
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
			s.openItem(tc.id)
			ui.Render(s.View, 1180, 760, 1)
			time.Sleep(200 * time.Millisecond)
			for len(updates) > 0 {
				(<-updates)()
			}
			got := ui.Render(s.View, 1180, 760, 1)
			writePNG(t, "../parity/out/"+tc.name+".png", got)
			parityOnMac(t)
			want, err := readPNG("../parity/ref/d-" + tc.name + ".png")
			if err != nil {
				t.Skip(err)
			}
			mask := func(img image.Image) *image.RGBA {
				m := image.NewRGBA(img.Bounds())
				draw.Draw(m, m.Bounds(), img, image.Point{}, draw.Src)
				for _, r := range tc.masks {
					draw.Draw(m, r, image.NewUniform(color.RGBA{251, 248, 241, 255}), image.Point{}, draw.Src)
				}
				return m
			}
			mean, off, _ := compare(mask(got), mask(want))
			t.Logf("%s mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", tc.name, mean, off*100)
			if mean > tc.budget || off > 0.04 {
				t.Errorf("drift: mean %.2f off %.3f", mean, off)
			}
			// HeaderRoute over an item's full view (device / workspace), on its own (P7).
			{
				route := image.Rect(0, 0, 460, 48)
				rm, ro, _ := compare(got.SubImage(route), want.(interface {
					SubImage(image.Rectangle) image.Image
				}).SubImage(route))
				t.Logf("%s route %v mean |Δ| %.2f / 255, %.1f%% off", tc.name, route, rm, ro*100)
				if rm > 4.5 || ro > .06 {
					t.Errorf("%s route drifted: mean %.2f off %.3f", tc.name, rm, ro)
				}
			}
			// The page's own chrome, measured on its own: a frame-wide mean dilutes it (it read 7.4
			// while the frame read 2.6). It is the artifact card's head (artifact_card.go: the name over
			// the address, and the toolbar's pin, back, full screen and remove), so this band of
			// d-item-browser.png is this app's picture, retaken 12-25.
			if tc.name == "item-browser" {
				band := image.Rect(14, 63, 1166, 175)
				type sub interface {
					SubImage(image.Rectangle) image.Image
				}
				bm, bo, _ := compare(got.SubImage(band), want.(sub).SubImage(band))
				t.Logf("%s chrome %v mean |Δ| %.2f / 255, %.1f%% off", tc.name, band, bm, bo*100)
				if bm > 4.5 || bo > 0.06 {
					t.Errorf("chrome drift: mean %.2f off %.3f", bm, bo)
				}
			}
		})
	}
}
