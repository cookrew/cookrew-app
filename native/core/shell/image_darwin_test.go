//go:build darwin && !ios && cgo

package shell

import (
	"image"
	"testing"
)

// meanDiff is how far apart two same-sized pictures are, 0..255: the average
// difference of their 8×8 blocks' brightness. Two resamplers (vImage's
// Lanczos, Go's approximate bilinear) put a single pixel of fine text in
// different places; a block of it, a panel's edge, a crop's offset, they
// must agree on.
func meanDiff(t *testing.T, a, b image.Image) float64 {
	t.Helper()
	if a.Bounds().Size() != b.Bounds().Size() {
		t.Fatalf("sizes differ: %v vs %v", a.Bounds(), b.Bounds())
	}
	const k = 8
	block := func(img image.Image, bx, by int) float64 {
		r := img.Bounds()
		var s float64
		for y := 0; y < k; y++ {
			for x := 0; x < k; x++ {
				cr, cg, cb, _ := img.At(r.Min.X+bx*k+x, r.Min.Y+by*k+y).RGBA()
				s += float64(cr>>8+cg>>8+cb>>8) / 3
			}
		}
		return s / (k * k)
	}
	var sum, n float64
	size := a.Bounds().Size()
	for by := 0; by < size.Y/k; by++ {
		for bx := 0; bx < size.X/k; bx++ {
			d := block(a, bx, by) - block(b, bx, by)
			if d < 0 {
				d = -d
			}
			sum += d
			n++
		}
	}
	return sum / n
}

// The Mac fits a frame with its own codec, and that frame is the one Go's
// would have made: the same size by the same rule, the same picture within
// JPEG's noise, whole or cropped.
func TestSystemFitMatchesGo(t *testing.T) {
	desk := retinaDesk(t)
	cases := []Fit{
		{MaxSide: 1920, Quality: 70},
		{MaxSide: 1920, Quality: 70, Crop: &Rect{X: 0.25, Y: 0.1, W: 0.5, H: 0.6}},
		{MaxSide: 4000, Quality: 70, Crop: &Rect{X: 0.5, Y: 0.5, W: 0.5, H: 0.5}},
	}
	for _, f := range cases {
		sys, sw, sh, ok := systemFit(desk, f)
		if !ok {
			t.Fatalf("%+v: the system could not fit a JPEG it should read", f)
		}
		gob, gw, gh, err := goFit(desk, f)
		if err != nil {
			t.Fatal(err)
		}
		if sw != gw || sh != gh {
			t.Fatalf("%+v: system %d×%d, go %d×%d", f, sw, sh, gw, gh)
		}
		got := decodeJPEG(t, sys)
		if got.Bounds().Dx() != sw || got.Bounds().Dy() != sh {
			t.Fatalf("%+v: said %d×%d, JPEG is %v", f, sw, sh, got.Bounds())
		}
		if d := meanDiff(t, got, decodeJPEG(t, gob)); d > 3 {
			t.Fatalf("%+v: system and go frames differ by %.1f/255 on average", f, d)
		}
	}
	// The red half of a PNG, through the system path.
	png := picture(t, 200, 100, true)
	out, w, h, ok := systemFit(png, Fit{MaxSide: 1920, Crop: &Rect{X: 0.5, W: 0.5, H: 1}})
	if !ok || w != 100 || h != 100 {
		t.Fatalf("png crop: ok=%v %d×%d", ok, w, h)
	}
	if r, _, _, _ := decodeJPEG(t, out).At(50, 50).RGBA(); r < 0xc000 {
		t.Fatalf("the crop is not the right half (red %x)", r)
	}
	if _, _, _, ok := systemFit([]byte("nope"), Fit{MaxSide: 100}); ok {
		t.Fatal("garbage was fitted")
	}
}

func BenchmarkGoFitRetinaDesk(b *testing.B) {
	src := retinaDesk(b)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, _, _, err := goFit(src, Fit{MaxSide: 1920, Quality: 70}); err != nil {
			b.Fatal(err)
		}
	}
}
