package app

import (
	"context"
	"image"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Theme QA round 2: the close confirmation still cast a shadow under POI. The
// proof is in the pixels: just under the panel's foot the ground is darker than
// it is further down only where a drop shadow falls. Paper is the control: the
// same probe must find its shadow there, so a blind probe cannot pass POI.
func TestConfirmationCastsNoShadowUnderPOI(t *testing.T) {
	paper := confirmFootShade(t, "ink")
	poi := confirmFootShade(t, "poi")
	t.Logf("darkening under the panel's foot: Paper %.2f, POI %.2f (of 255)", paper, poi)
	if paper < 3 {
		t.Fatalf("the probe saw no shadow under Paper's panel (%.2f): it cannot judge POI", paper)
	}
	if poi > 1 {
		t.Fatalf("POI's confirmation casts a shadow: %.2f darker under its foot", poi)
	}
}

// confirmFootShade opens the close confirmation over the agents stop and
// measures how much darker the rows just under the panel are than the rows
// 44 below, along a column inside the panel's span clear of the stage.
func confirmFootShade(t *testing.T, skin string) float64 {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, &skinSource{accountSource: &accountSource{fx: loadFixture(t)}, answer: "hold"}, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	tt := ui.NewTester(s.View, 1180, 760)
	for s.localMachine() == nil || s.localMachine().Snapshot == nil || s.Workspace == nil {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("no fixture workspace")
		}
	}
	s.Skin = skin
	s.goStop(StopAgents)
	s.closing = "rr-reviewer"
	drain(updates)
	tt.Frame()
	tt.Frame()
	img := tt.Image()
	scale := float64(img.Bounds().Dx()) / 1180
	x := int(270 * scale) // inside the 680-wide panel (left 250), clear of the crew
	// Up from the empty ground under the panel: a shadow only ramps, the panel's
	// own edge is the first sharp step (the text inside it is never reached).
	foot := -1
	for y := int(560 * scale); y > int(300*scale); y-- {
		if d := luma(img, x, y-1) - luma(img, x, y); d > 12 || d < -12 {
			foot = y
			break
		}
	}
	if foot < 0 {
		t.Fatalf("%s: no panel foot found over the ground", skin)
	}
	writePNG(t, t.TempDir()+"/"+skin+"-confirm.png", img)
	// The darkest of the rows hugging the foot (a 1/2 lift lives in the first three,
	// a 10/28 one in the first dozen), against the ground 46..53 under it.
	far := 0.0
	for d := 46; d < 54; d++ {
		far += luma(img, x, foot+int(float64(d)*scale))
	}
	far /= 8
	shade := 0.0
	for d := 0; d <= 12; d++ {
		shade = max(shade, far-luma(img, x, foot+int(float64(d)*scale)))
	}
	return shade
}

func luma(img *image.RGBA, x, y int) float64 {
	c := img.RGBAAt(x, y)
	return 0.2126*float64(c.R) + 0.7152*float64(c.G) + 0.0722*float64(c.B)
}
