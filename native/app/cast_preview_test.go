package app

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
	"github.com/egoist/mygo/ui"
)

// A view asks for a screen's small first picture only when it has none of it to show: not for a page,
// which has its still, nor for a line that takes another's place, whose last picture is a better one.
func TestASmallFirstPictureIsAskedForWhereThereIsNone(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s := sw.s
		mac := &sharpMac{Source: s.src, far: sw.kind != sourceOwn}
		s.src = mac
		asks := func(address string, prev *castView) (*castView, bool) {
			t.Helper()
			card := s.itemCard("rr-browser")
			card.URL = address
			card.Tabs = nil
			var slot *castView
			v := s.openCastAt(&slot, "rr-browser", "", prev)
			t.Cleanup(func() { closeCastAt(&slot) })
			if mac.h.H264 != h264dec.Available() {
				t.Errorf("it dials with H.264 %v", mac.h.H264)
			}
			return v, mac.h.Preview
		}
		if _, asked := asks("https://docs.example/start", nil); asked {
			t.Error("a page asks for one")
		}
		first, asked := asks("screen://main", nil)
		if !asked {
			t.Error("a screen seen for the first time asks for none")
		}
		first.frame = ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 4, 4)))
		if _, asked := asks("screen://main", first); asked {
			t.Error("a view with the last line's picture asks for a small one over it")
		}
	})
}

// smallOf is a picture as the machine makes the small one: 360 on the long side, quality 35.
func smallOf(t *testing.T, src *image.RGBA) []byte {
	t.Helper()
	w := 360
	h := src.Rect.Dy() * w / src.Rect.Dx()
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			var r, g, b, n int
			for sy := y * src.Rect.Dy() / h; sy < (y+1)*src.Rect.Dy()/h; sy++ {
				for sx := x * src.Rect.Dx() / w; sx < (x+1)*src.Rect.Dx()/w; sx++ {
					c := src.RGBAAt(sx, sy)
					r, g, b, n = r+int(c.R), g+int(c.G), b+int(c.B), n+1
				}
			}
			out.SetRGBA(x, y, color.RGBA{uint8(r / n), uint8(g / n), uint8(b / n), 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: 35}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// aDesk is a computer's screen with a menu bar, three windows and a dock, light or dark.
func aDesk(dark bool) *image.RGBA {
	return ui.Render(func(c *ui.Context) {
		ground, paper, ink, bar := ui.RGB(120, 150, 190), ui.RGB(252, 252, 253), ui.RGB(34, 34, 40), ui.RGB(236, 238, 242)
		if dark {
			ground, paper, ink, bar = ui.RGB(28, 32, 48), ui.RGB(24, 24, 29), ui.RGB(222, 222, 230), ui.RGB(44, 45, 52)
		}
		window := func(x, y, w, h float64, title string, lines int) {
			At(ui.Column(c).Size(float32(w), float32(h)).Radius(12).Background(paper).Clip().Children(func() {
				ui.Row(c).FillWidth().Height(36).Background(bar).Padding(0, 14).Gap(8).AlignItems(ui.Center).Children(func() {
					for _, dot := range []ui.Color{ui.RGB(236, 106, 94), ui.RGB(244, 191, 79), ui.RGB(97, 197, 84)} {
						ui.Box(c).Size(12, 12).Radius(6).Background(dot)
					}
					ui.Text(c, title).FontSize(14).FontWeight(600).TextColor(ink)
				})
				ui.Column(c).Padding(18).Gap(9).Children(func() {
					for i := range lines {
						ui.Text(c, []string{"Every card is where it was left", "The build passed on all three systems", "Two files changed since you last looked"}[i%3]).FontSize(15).TextColor(ink).NoWrap()
					}
				})
			}), x, y)
		}
		ui.Box(c).Size(1512, 982).Background(ground).Children(func() {
			At(ui.Row(c).Size(1512, 32).Background(bar).Padding(0, 16).Gap(18).AlignItems(ui.Center).Children(func() {
				for _, word := range []string{"Cookrew", "File", "Edit", "View", "Window", "Help"} {
					ui.Text(c, word).FontSize(14).TextColor(ink)
				}
			}), 0, 0)
			window(60, 80, 640, 560, "Notes", 18)
			window(560, 220, 700, 580, "Terminal", 19)
			window(1080, 90, 380, 420, "Calendar", 12)
			At(ui.Row(c).Size(560, 72).Radius(20).Background(bar).Padding(10).Gap(12).Children(func() {
				for i := range 9 {
					ui.Box(c).Size(50, 50).Radius(12).Background(ui.RGB(uint8(60+i*20), uint8(200-i*14), uint8(110+i*13)))
				}
			}), 476, 896)
		})
	}, 1512, 982, 1)
}

// The view with it, for the eyes (COOKREW_MARK_SHOTS=<folder>): the small one, then the picture.
func TestTheSmallPicturesPictures(t *testing.T) {
	if os.Getenv("COOKREW_MARK_SHOTS") == "" {
		t.Skip("COOKREW_MARK_SHOTS=<folder> to draw them")
	}
	for _, dark := range []bool{false, true} {
		s, _ := nativeStore(t, "https://docs.example/start", nil)
		mac := &sharpMac{Source: s.src, far: true}
		s.src = mac
		v := s.openCast("c1", "", nil)
		mac.h.OnOpen()
		mac.h.OnMessage(map[string]any{"t": "ready", "w": 1512.0, "h": 982.0, "revision": 1.0})
		mac.h.OnMessage(map[string]any{"t": "status", "state": "live", "use": "computer", "input": true})
		tt := ui.NewTester(func(c *ui.Context) { v.view(c, InkOf(s.Skin, dark), "page", 390, 254) }, 390, 254)
		desk := aDesk(dark)
		small := smallOf(t, desk)
		look := map[bool]string{false: "light", true: "dark"}[dark]
		for i, picture := range [][]byte{small, jpegBytes(t, desk)} {
			mac.h.OnMessage(map[string]any{"t": "frame", "seq": float64(i + 1), "jpeg": picture, "meta": map[string]any{"revision": 1.0, "displayScale": 0.24}})
			tt.Frame()
			markShot(t, tt, look+"-"+[]string{"1-small", "2-sharp"}[i])
		}
		t.Logf("%s: the small one is %d KB", look, len(small)/1024)
		s.closeCast()
	}
}

func jpegBytes(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
