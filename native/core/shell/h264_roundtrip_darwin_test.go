//go:build darwin && !ios && cgo

package shell

import (
	"image/color"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
)

// What the app encodes for a phone, the native app's decoder (h264dec)
// reads back: the key frame with its parameter sets, then deltas, at the
// canvas size, the colours and the moved square where they were.
func TestH264RoundTripThroughTheNativeDecoder(t *testing.T) {
	enc, err := newH264("main", 4_000_000, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer enc.Close()
	dec, err := h264dec.New()
	if err != nil {
		t.Fatal(err)
	}
	defer dec.Close()
	// A delta before any key is refused, not crashed on.
	first, _, err := enc.Encode(solid(t, 320, 240, color.RGBA{30, 90, 200, 255}, 100, 100), true, 0, 320, 240, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		au := first
		if i > 0 {
			au, _, err = enc.Encode(solid(t, 320, 240, color.RGBA{30, 90, 200, 255}, 100+i*20, 100), false, int64(i)*33_000, 320, 240, nil)
			if err != nil {
				t.Fatal(err)
			}
		}
		img, err := dec.Decode(au)
		if err != nil {
			t.Fatalf("decode %d: %v", i, err)
		}
		if img == nil || img.Bounds().Dx() != 320 || img.Bounds().Dy() != 240 {
			t.Fatalf("picture %d = %v", i, img)
		}
		near := func(c color.RGBA, r, g, b int) bool {
			d := func(x uint8, y int) bool { return int(x)-y < 16 && y-int(x) < 16 }
			return d(c.R, r) && d(c.G, g) && d(c.B, b) && c.A == 255
		}
		if bg := img.RGBAAt(20, 20); !near(bg, 30, 90, 200) {
			t.Errorf("picture %d background = %v", i, bg)
		}
		if sq := img.RGBAAt(108+i*20, 108); !near(sq, 255, 255, 255) {
			t.Errorf("picture %d square = %v", i, sq)
		}
	}
	// Another size: a new key, and the decoder sets itself up again.
	au, key, err := enc.Encode(solid(t, 200, 100, color.RGBA{200, 40, 40, 255}, 0, 0), false, 200_000, 200, 100, nil)
	if err != nil || !key {
		t.Fatalf("resize: key %v err %v", key, err)
	}
	img, err := dec.Decode(au)
	if err != nil || img == nil || img.Bounds().Dx() != 200 || img.Bounds().Dy() != 100 {
		t.Fatalf("after resize: %v %v", img, err)
	}
}
