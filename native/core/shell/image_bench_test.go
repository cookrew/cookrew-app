package shell

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand"
	"os"
	"testing"
)

// A Retina desktop as screencapture hands it over: 3456×2234 device pixels
// of flat panels and small high-contrast marks (text), JPEG. The cast fits it
// to SCREEN_FRAME_MAX_SIDE (1920) every frame, so this is the per-frame cost
// the app pays before a phone sees anything.
func retinaDesk(tb testing.TB) []byte {
	tb.Helper()
	if f := os.Getenv("COOKREW_BENCH_FRAME"); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			tb.Fatal(err)
		}
		return b
	}
	const w, h = 3456, 2234
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	r := rand.New(rand.NewSource(1))
	panels := []color.RGBA{{246, 246, 247, 255}, {30, 30, 34, 255}, {255, 255, 255, 255}, {232, 240, 254, 255}}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, panels[(x/864+y/744)%len(panels)])
		}
	}
	// Lines of "text": short dark runs on a 34px line pitch, as a terminal or an editor.
	for y := 40; y < h-30; y += 34 {
		for x := 24; x < w-24; {
			run := 8 + r.Intn(60)
			for dx := 0; dx < run && x+dx < w; dx++ {
				for dy := 0; dy < 20; dy++ {
					if r.Intn(3) == 0 {
						img.SetRGBA(x+dx, y+dy, color.RGBA{20, 20, 20, 255})
					}
				}
			}
			x += run + 10 + r.Intn(20)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		tb.Fatal(err)
	}
	return buf.Bytes()
}

func BenchmarkFitRetinaDesk(b *testing.B) {
	src := retinaDesk(b)
	b.SetBytes(int64(len(src)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, _, _, err := fitJPEG(src, Fit{MaxSide: 1920, Quality: 70}); err != nil {
			b.Fatal(err)
		}
	}
}
