package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// P6's references: the zoom bar's groups (zoom/BarGroups.tsx) at the agents
// and artifacts stops, and the navigator on a phone (zoom/ZoomView.tsx,
// narrow) with a browser in full (MobileBrowserFrame.tsx). Shot from the
// renderer on the fixture by native/parity/ref-p6.mjs.
//
//	go test ./app -run P6Parity -v

// p6Store is the demo cast at a stop, as the fixture leaves it, with a settle
// that applies what the loaders found meanwhile.
func p6Store(t *testing.T, stop Stop) (*Store, func()) {
	t.Helper()
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	src := p2DeskSource{accountSource: &accountSource{fx: fx}}
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: stop, src: src, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	// The reference holds its moving faces at their first frame (ref-p6.mjs).
	s.p6.faceAt = func() float64 { return 0 }
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	settle := func() {
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, settle
}

// p6Draw renders the store at w×h (a first frame notes what the second
// reads) and compares a crop of it with parity/ref/p6-<name>.png.
func p6Draw(t *testing.T, s *Store, settle func(), name string, w, h int, crop image.Rectangle, mean, off float64) {
	t.Helper()
	p6DrawAs(t, s, settle, name, name, w, h, crop, mean, off)
}

// p6DrawAs compares against parity/ref/p6-<ref>.png, writing parity/out/p6-<name>*.png.
func p6DrawAs(t *testing.T, s *Store, settle func(), ref, name string, w, h int, crop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	view := ui.NewTester(s.View, w, h)
	view.Frame()
	time.Sleep(50 * testSlow * time.Millisecond) // the loaders' quiet window, longer under -race (race_on_test.go)
	settle()
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, "p6-"+name+".png"), got)
	parityOnMac(t)
	refImg, err := readPNG(filepath.Join("..", "parity", "ref", "p6-"+ref+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p6.mjs", name, err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, diff := compare(got.SubImage(crop), refImg.(subImager).SubImage(crop))
	writePNG(t, filepath.Join(out, "p6-"+name+"-diff.png"), diff)
	t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", name, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/p6-%s-diff.png",
			name, m, mean, o*100, off*100, name)
	}
}

func TestP6Parity(t *testing.T) {
	t.Run("bar-agents", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		p6Draw(t, s, settle, "bar-agents", 1180, 760, image.Rect(553, 704, 780, 742), 4.5, 0.06)
	})
	t.Run("bar-items", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		p6Draw(t, s, settle, "bar-items", 1180, 760, image.Rect(553, 704, 780, 742), 4.5, 0.06)
	})
	// MobileBrowserFrame on the desk: the page in full, its frame with no picture yet (the
	// reference's bridge streams pages but has no stream to give), its status and its button.
	t.Run("frame", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		// A bridge with no stream to give (the reference's demo bridge).
		s.noCast = true
		s.closeCast()
		s.openItem("rr-browser")
		p6Draw(t, s, settle, "frame", 1180, 760, image.Rect(15, 176, 1165, 655), 4.5, 0.06)
	})
	// The bar on a phone (zoom.css · max-width 700, 400): cropped to the pill, at two stops.
	t.Run("phone-bar-crew", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		p6DrawAs(t, s, settle, "phone-crew", "phone-bar-crew", 390, 844, image.Rect(8, 786, 382, 830), 4.5, 0.06)
	})
	t.Run("phone-bar-devices", func(t *testing.T) {
		s, settle := p6Store(t, StopDevices)
		p6DrawAs(t, s, settle, "phone-devices", "phone-bar-devices", 390, 844, image.Rect(8, 786, 382, 830), 4.5, 0.06)
	})
	// The crew on a phone (ZoomView.tsx narrow · phoneCamera): under the header, over the bar.
	t.Run("phone-crew-scene", func(t *testing.T) {
		s, settle := p6Store(t, StopAgents)
		p6DrawAs(t, s, settle, "phone-crew", "phone-crew-scene", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
	// The artifacts on a phone (phoneThumbs): under the header, over the bar.
	t.Run("phone-items-scene", func(t *testing.T) {
		s, settle := p6Store(t, StopArtifacts)
		p6DrawAs(t, s, settle, "phone-items", "phone-items-scene", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
	// The workspaces stop on a phone: its title 1:1 over the grid, the per-row pill without
	// the tile type (a desk's pick), and the door above the bar.
	t.Run("phone-ws-head", func(t *testing.T) {
		s, settle := p6Store(t, StopWorkspaces)
		p6DrawAs(t, s, settle, "phone-workspaces", "phone-ws-head", 390, 844, image.Rect(0, 55, 390, 103), 4.5, 0.06)
	})
	t.Run("phone-ws-door", func(t *testing.T) {
		s, settle := p6Store(t, StopWorkspaces)
		p6DrawAs(t, s, settle, "phone-workspaces", "phone-ws-door", 390, 844, image.Rect(100, 712, 290, 760), 4.5, 0.06)
	})
	// A page in full on a phone (MobileBrowserFrame in its sheet): the sheet 8 in, its head at
	// 13, the browser's head 44 with 30 buttons, the pager without arrows; the app's header above
	// and the prompt under it are their own components'.
	t.Run("phone-frame-sheet", func(t *testing.T) {
		// 12-10 (owner): the native sheet's head is the page's head — one row, the open tab's
		// address under the name, a round + after it and Full screen by the pin, no Minimize.
		// The renderer's item sheet still draws its title over a second address row, so the
		// head differs by design: back on once ItemView/BrowserLayer draw that one row.
		t.Skip("the native sheet's one-row browser head is ahead of the renderer (owner 12-10)")
		s, settle := p6Store(t, StopArtifacts)
		s.noCast = true
		s.closeCast()
		s.openItem("rr-browser")
		p6DrawAs(t, s, settle, "phone-frame", "phone-frame-sheet", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
	// The workspaces stop on a phone, under the header and over the bar: the tiles at the stop's scale.
	t.Run("phone-ws-scene", func(t *testing.T) {
		s, settle := p6Store(t, StopWorkspaces)
		p6DrawAs(t, s, settle, "phone-workspaces", "phone-ws-scene", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
	// Every machine on a phone, under the header and over the bar: the layout, the
	// held words and the gauges' stretched rows are in; the frames' 0.6 px lines are not.
	t.Run("phone-devices-scene", func(t *testing.T) {
		s, settle := p6Store(t, StopDevices)
		p6DrawAs(t, s, settle, "phone-devices", "phone-devices-scene", 390, 844, image.Rect(0, 55, 390, 780), 4.5, 0.06)
	})
}
