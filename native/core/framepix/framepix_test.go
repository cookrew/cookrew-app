package framepix

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"testing"
)

// page is a picture with what a page has: flat paper, hard text-like edges, colour.
func page(w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), &image.Uniform{color.RGBA{250, 250, 247, 255}}, image.Point{}, draw.Src)
	for y := 8; y < h-8; y += 12 {
		for x := 8; x < w-8; x++ {
			if (x/3+y/12)%4 != 0 {
				img.Set(x, y, color.RGBA{20, 20, 30, 255})
				img.Set(x, y+1, color.RGBA{20, 20, 30, 255})
			}
		}
	}
	draw.Draw(img, image.Rect(0, 0, 20, 20), &image.Uniform{color.RGBA{220, 30, 40, 255}}, image.Point{}, draw.Src)
	return img
}

func encodeJPEG(t testing.TB, img image.Image, q int) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: q}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func encodePNG(t testing.TB, img image.Image) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestSizeReadsTheHeaderOnly(t *testing.T) {
	for name, raw := range map[string][]byte{
		"jpeg": encodeJPEG(t, page(321, 123), 60),
		"png":  encodePNG(t, page(321, 123)),
	} {
		w, h, ok := Size(raw)
		if !ok || w != 321 || h != 123 {
			t.Errorf("%s: Size = %d×%d %v, want 321×123", name, w, h, ok)
		}
	}
	for _, raw := range [][]byte{nil, []byte("nope"), {0xff, 0xd8, 0xff}} {
		if _, _, ok := Size(raw); ok {
			t.Errorf("Size(%q) took garbage", raw)
		}
	}
}

// meanError is how far a decoded picture is from the page it was made of, per channel.
func meanError(t *testing.T, src *image.RGBA, got image.Image) float64 {
	t.Helper()
	if got.Bounds() != src.Bounds() {
		t.Fatalf("bounds %v, want %v", got.Bounds(), src.Bounds())
	}
	sum, n := 0, 0
	for y := 0; y < src.Rect.Dy(); y++ {
		for x := 0; x < src.Rect.Dx(); x++ {
			r, g, b, a := got.At(x, y).RGBA()
			if a>>8 != 255 {
				t.Fatalf("alpha %d at %d,%d: a frame is opaque", a>>8, x, y)
			}
			s := src.RGBAAt(x, y)
			for _, d := range []int{int(r>>8) - int(s.R), int(g>>8) - int(s.G), int(b>>8) - int(s.B)} {
				sum += max(d, -d)
				n++
			}
		}
	}
	return float64(sum) / float64(n)
}

// A lossless frame comes out exactly; a JPEG at least as close to the page as
// Go's own decoder (MyGo's, before) brings it. ImageIO smooths the halved
// colour back as libjpeg-turbo does, where Go repeats it, so the two differ at
// coloured edges (up to 67 levels on this page) and ImageIO's is the nearer.
func TestDecodeIsTheFrameAndOpaque(t *testing.T) {
	src := page(220, 144)
	var p Pool
	got, err := p.Decode(encodePNG(t, src))
	if err != nil {
		t.Fatal(err)
	}
	if e := meanError(t, src, got); e != 0 {
		t.Errorf("png: mean error %.3f, want 0", e)
	}
	raw := encodeJPEG(t, src, 60)
	got, err = p.Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	ours, goes := meanError(t, src, got), meanError(t, src, ref)
	if ours > goes+0.25 {
		t.Errorf("jpeg: mean error %.2f, Go's decoder %.2f", ours, goes)
	}
}

// The desktop's page decodes 60 frames a second at 2x: the buffers go round, not to the collector.
func TestPoolReusesAPutBackBuffer(t *testing.T) {
	var p Pool
	raw := encodeJPEG(t, page(200, 100), 60)
	a, err := p.Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	first := &a.Pix[0]
	p.Put(a)
	b, err := p.Decode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if &b.Pix[0] != first {
		t.Error("a buffer put back was not used again")
	}
	if len(b.Pix) != 200*100*4 || b.Stride != 800 {
		t.Errorf("pix %d stride %d", len(b.Pix), b.Stride)
	}
	// A buffer of another size is kept for its own size, and the pool stays small.
	for range 10 {
		p.Put(&image.RGBA{Pix: make([]byte, 16), Stride: 8, Rect: image.Rect(0, 0, 2, 2)})
	}
	if n := p.kept(); n > keep {
		t.Errorf("pool kept %d buffers, at most %d", n, keep)
	}
}

// A frame no GPU texture can hold is refused before anything is allocated for
// it (the 12-04 artifacts crash: Metal aborts past 16384 a side).
func TestDecodeRefusesAFrameTooBigToShow(t *testing.T) {
	raw := encodeJPEG(t, page(16, 16), 60)
	// The SOF0 marker's height and width, rewritten to 20000×20000.
	i := bytes.Index(raw, []byte{0xff, 0xc0})
	if i < 0 {
		t.Fatal("no SOF0")
	}
	binary.BigEndian.PutUint16(raw[i+5:], 20000)
	binary.BigEndian.PutUint16(raw[i+7:], 20000)
	var p Pool
	if _, err := p.Decode(raw); err == nil {
		t.Fatal("a 20000×20000 frame was taken")
	}
	if _, err := p.Decode([]byte("not a picture")); err == nil {
		t.Fatal("garbage was taken")
	}
}

func BenchmarkDecode2xFrame(b *testing.B) {
	raw := encodeJPEG(b, page(2200, 1440), 60)
	var p Pool
	b.ResetTimer()
	for b.Loop() {
		img, err := p.Decode(raw)
		if err != nil {
			b.Fatal(err)
		}
		p.Put(img)
	}
}
