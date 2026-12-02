package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p2StripedSource is the fixture whose cast sends one frame of horizontal
// stripes, so a picture moved by a pixel would show.
type p2StripedSource struct{ *accountSource }

func (p p2StripedSource) OpenCast(id string, h source.CastHandlers) source.CastLine {
	c := &fakeCast{a: p.accountSource, h: h}
	go func() {
		h.OnOpen()
		h.OnMessage(map[string]any{"t": "ready", "w": 800.0, "h": 600.0, "revision": 3.0, "mobile": false})
		h.OnMessage(map[string]any{"t": "viewport-state", "width": 800.0, "height": 600.0, "revision": 3.0, "mobile": false, "agentHeld": false, "transitioning": false, "owner": "self", "viewerCount": 1.0})
		img := image.NewRGBA(image.Rect(0, 0, 800, 600))
		for y := 0; y < 600; y++ {
			c := color.RGBA{250, 248, 244, 255}
			if (y/6)%2 == 0 {
				c = color.RGBA{40, 60, 110, 255}
			}
			for x := 0; x < 800; x++ {
				img.Set(x, y, c)
			}
		}
		var b bytes.Buffer
		png.Encode(&b, img)
		h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": b.Bytes(), "meta": map[string]any{"revision": 3.0}})
	}()
	return c
}

// TestP2PictureStillUnderAFinger is MobileBrowserFrame's LEAD_MOVES_THE_PICTURE
// = false (dev a27a0629, owner 2026-11-30: 画面完全不动): a finger panning the
// page sends its touches, and the picture changes only when a frame does —
// it never slides ahead of what has arrived.
func TestP2PictureStillUnderAFinger(t *testing.T) {
	src := p2StripedSource{&accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopArtifacts}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 760)
	poll := func(what string, ready func() bool) {
		t.Helper()
		for {
			tt.Frame()
			if ready() {
				return
			}
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("%s: %q", what, tt.Texts())
			}
		}
	}
	poll("the artifacts", func() bool { return s.Workspace != nil })
	id := ""
	for _, n := range s.Workspace.Nodes {
		if n.Kind == "browser" && len(n.Tabs) < 2 {
			id = n.ID
			break
		}
	}
	if id == "" {
		t.Fatal("no browser on the fixture")
	}
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse, AnyPointer: ui.PointerCoarse})
	s.openItem(id)
	// The view's own stream (one per tab, browser_layer.go): asking castOf here would open another.
	poll("the frame", func() bool { v := s.cast; return v != nil && v.id == id && v.frame != nil })
	r, ok := tt.Find(s.itemCard(id).Name + "'s page")
	if !ok {
		t.Fatalf("no page: %q", tt.Texts())
	}
	tt.Frame()
	area := image.Rect(int(r.X)+20, int(r.Y)+20, int(r.X+r.W)-20, int(r.Y+r.H)-20)
	// A copy: the Tester draws each frame into the same image.
	before := image.NewRGBA(area)
	draw.Draw(before, area, tt.Image(), area.Min, draw.Src)
	src.mu.Lock()
	src.sentCast = nil
	src.mu.Unlock()

	cx, cy := r.X+r.W/2, r.Y+r.H/2
	tt.TouchDown(1, cx, cy+120)
	tt.FingerDown(cx, cy+120)
	tt.Frame()
	for i := 1; i <= 4; i++ {
		y := cy + 120 - float32(i)*50
		tt.TouchMove(1, cx, y)
		tt.FingerMove(cx, y)
		tt.Frame()
		// Mid-gesture, no new frame: the picture is where it was.
		now := tt.Image().SubImage(area).(*image.RGBA)
		for row := area.Min.Y; row < area.Max.Y; row++ {
			for col := area.Min.X; col < area.Max.X; col += 7 {
				if now.RGBAAt(col, row) != before.RGBAAt(col, row) {
					t.Fatalf("move %d: the picture moved at (%d,%d) without a frame", i, col, row)
				}
			}
		}
	}
	tt.TouchUp(1, cx, cy-80)
	tt.FingerUp(cx, cy-80)
	tt.Frame()

	src.mu.Lock()
	defer src.mu.Unlock()
	moves := 0
	for _, m := range src.sentCast {
		if m["t"] == "touchmove" {
			moves++
		}
	}
	if moves == 0 {
		t.Fatalf("the pan never reached the page: %v", src.sentCast)
	}
}
