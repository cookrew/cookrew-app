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

// P8's desktop half of the new-thing/ components: the devices stop with a way
// to make a device (DesktopDeviceCreation.tsx · useDesktopDeviceTiles), against
// parity/ref/p8-desk-*.png that ref-p8.mjs shoots from the app's own page,
// signed in, its bridge given console-scenes.json's offers and orders.

// p8DeskSource is the parity desk with cloud sandboxes: the scene's offers and orders.
type p8DeskSource struct {
	p2DeskSource
	providers, orders []map[string]any
}

func p8OK(v any) (json.RawMessage, error) {
	b, err := json.Marshal(map[string]any{"ok": true, "value": v})
	return b, err
}

func (p p8DeskSource) SandboxProviders(context.Context) (json.RawMessage, error) {
	return p8OK(p.providers)
}
func (p p8DeskSource) SandboxOrders(context.Context) (json.RawMessage, error) {
	return p8OK(p.orders)
}
func (p p8DeskSource) SandboxOrder(context.Context, string, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":false,"why":"not here"}`), nil
}
func (p p8DeskSource) SandboxEnd(context.Context, string) (json.RawMessage, error) {
	return p8OK(nil)
}

func TestP8ParityDesk(t *testing.T) {
	d := p8Load(t)
	for _, sc := range []struct {
		name   string
		orders []map[string]any
	}{{"desk-tiles", d.Orders}, {"desk-door", nil}} {
		t.Run(sc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopDevices)
			s.src = p8DeskSource{p2DeskSource: s.src.(p2DeskSource), providers: d.Providers, orders: sc.orders}
			s.account.status.Username = "fp" // signed in: the panel reads the orders (DesktopDeviceCreation · watch)
			view := ui.NewTester(s.View, 1180, 760)
			for i := 0; i < 4; i++ {
				view.Frame()
				time.Sleep(50 * time.Millisecond * testSlow)
				settle()
			}
			view.Frame()
			got := view.Image()
			out := filepath.Join("..", "parity", "out")
			os.MkdirAll(out, 0o755)
			writePNG(t, filepath.Join(out, "p8-"+sc.name+".png"), got)
			parityOnMac(t)
			ref, err := readPNG(filepath.Join("..", "parity", "ref", "p8-"+sc.name+".png"))
			if err != nil {
				t.Fatalf("no reference (%v); run parity/ref-p8.mjs %s", err, sc.name)
			}
			type sub interface {
				SubImage(image.Rectangle) image.Image
			}
			// The canvas between the head (its avatar is the account scene's) and the bar; and the door.
			for part, r := range map[string]image.Rectangle{"canvas": image.Rect(0, 49, 1180, 690), "door": image.Rect(6, 55, 132, 99)} {
				mean, off, diff := compare(got.SubImage(r), ref.(sub).SubImage(r))
				if part == "canvas" {
					writePNG(t, filepath.Join(out, "p8-"+sc.name+"-diff.png"), diff)
				}
				t.Logf("%-12s %-7s %v mean |Δ| %.2f / 255, %.1f%% off", sc.name, part, r, mean, off*100)
				if mean > 4.5 || off > 0.06 {
					t.Errorf("%s/%s drifted from the renderer: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%)", sc.name, part, mean, off*100)
				}
			}
			// The order and the new device's tile stand in the row, on screen: the camera frames the
			// row they stand in (use-zoom-motion.ts · layoutOf(…, extras), fixed 2026-12-01).
			if sc.orders != nil {
				if r, ok := view.Find("Sandbox one"); !ok || r.X < 0 || r.X+r.W > 1180 {
					t.Errorf("the order's tile is not on screen: %v %v", r, ok)
				}
			}
		})
	}
}
