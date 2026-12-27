package shell

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
)

func picture(t *testing.T, w, h int, asPNG bool) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := color.RGBA{A: 255}
			if x >= w/2 {
				c.R = 255 // the right half is red, so a crop can be told apart
			}
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	var err error
	if asPNG {
		err = png.Encode(&buf, img)
	} else {
		err = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90})
	}
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func decodeJPEG(t *testing.T, b []byte) image.Image {
	t.Helper()
	img, err := jpeg.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	return img
}

// The daemon has no image codec (electron-shim.ts · nativeImage): a Mac
// screen's JPEG and a phone's PNG are fitted and cropped here, or every
// remote screen says "the captured image could not be read".
func TestImageAsk(t *testing.T) {
	b, _, _ := bridge()

	// A Retina screen's JPEG, fitted to the long side.
	out, err := b.Ask("$shell:image", []any{map[string]any{"op": "jpeg", "bytes": picture(t, 400, 200, false), "maxSide": 100.0}})
	if err != nil {
		t.Fatal(err)
	}
	m := out.(map[string]any)
	if m["width"] != 100 || m["height"] != 50 {
		t.Fatalf("fitted to %v×%v", m["width"], m["height"])
	}
	if got := decodeJPEG(t, m["jpeg"].([]byte)).Bounds(); got.Dx() != 100 || got.Dy() != 50 {
		t.Fatalf("jpeg is %v", got)
	}

	// A phone's PNG, small enough: kept its size, made JPEG.
	out, err = b.Ask("$shell:image", []any{map[string]any{"op": "jpeg", "bytes": picture(t, 60, 120, true), "maxSide": 1280.0}})
	if err != nil {
		t.Fatal(err)
	}
	if m := out.(map[string]any); m["width"] != 60 || m["height"] != 120 {
		t.Fatalf("png kept %v×%v", m["width"], m["height"])
	}

	// A window's roi, as fractions: the right half only, which is red.
	crop := map[string]any{"x": 0.5, "y": 0.0, "width": 0.5, "height": 1.0}
	out, err = b.Ask("$shell:image", []any{map[string]any{"op": "jpeg", "bytes": picture(t, 200, 100, true), "crop": crop, "maxSide": 1920.0}})
	if err != nil {
		t.Fatal(err)
	}
	m = out.(map[string]any)
	if m["width"] != 100 || m["height"] != 100 {
		t.Fatalf("cropped to %v×%v", m["width"], m["height"])
	}
	if r, _, _, _ := decodeJPEG(t, m["jpeg"].([]byte)).At(50, 50).RGBA(); r < 0xc000 {
		t.Fatalf("the crop is not the right half (red %x)", r)
	}

	if _, err := b.Ask("$shell:image", []any{map[string]any{"op": "jpeg", "bytes": []byte("nope"), "maxSide": 100.0}}); err == nil {
		t.Fatal("garbage was answered")
	}
	if _, err := b.Ask("$shell:image", []any{map[string]any{"op": "jpeg", "maxSide": 100.0}}); err == nil {
		t.Fatal("no bytes was answered")
	}
}

// A picture with something to see through is laid on white: a JPEG would show black there.
func TestATransparentPictureIsLaidOnWhite(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 400, 200)) // nothing in it at all
	var src bytes.Buffer
	if err := png.Encode(&src, img); err != nil {
		t.Fatal(err)
	}
	for name, fit := range map[string]func([]byte, Fit) ([]byte, int, int, error){"as asked": fitJPEG, "in Go": goFit} {
		for _, side := range []int{100, 0} { // fitted, and at its own size
			out, _, _, err := fit(src.Bytes(), Fit{MaxSide: side})
			if err != nil {
				t.Fatal(err)
			}
			if r, g, b, _ := decodeJPEG(t, out).At(20, 20).RGBA(); min(r, g, b) < 0xf000 {
				t.Errorf("%s, side %d: %x %x %x, want white", name, side, r, g, b)
			}
		}
	}
}
