package upright

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

// withOrientation is jpg with an EXIF block that names orientation o, in the byte order given.
func withOrientation(t *testing.T, jpg []byte, o int, order binary.ByteOrder) []byte {
	t.Helper()
	tiff := make([]byte, 8+2+12+4)
	if order == binary.LittleEndian {
		copy(tiff, "II")
	} else {
		copy(tiff, "MM")
	}
	order.PutUint16(tiff[2:], 42)
	order.PutUint32(tiff[4:], 8)
	order.PutUint16(tiff[8:], 1)
	order.PutUint16(tiff[10:], 0x0112)
	order.PutUint16(tiff[12:], 3)
	order.PutUint32(tiff[14:], 1)
	order.PutUint16(tiff[18:], uint16(o))
	body := append([]byte("Exif\x00\x00"), tiff...)
	segment := []byte{0xFF, 0xE1, 0, 0}
	binary.BigEndian.PutUint16(segment[2:], uint16(len(body)+2))
	out := append([]byte{}, jpg[:2]...)
	out = append(out, segment...)
	out = append(out, body...)
	return append(out, jpg[2:]...)
}

func plainJPEG(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 8, 6)), nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestOrientationReadsBothByteOrders(t *testing.T) {
	jpg := plainJPEG(t)
	for o := 1; o <= 8; o++ {
		for _, order := range []binary.ByteOrder{binary.LittleEndian, binary.BigEndian} {
			if got := Orientation(withOrientation(t, jpg, o, order)); got != o {
				t.Errorf("orientation %d (%v) read as %d", o, order, got)
			}
		}
	}
}

func TestOrientationOfWhatNamesNoneIsAsStored(t *testing.T) {
	jpg := plainJPEG(t)
	marked := withOrientation(t, jpg, 6, binary.BigEndian)
	for name, data := range map[string][]byte{
		"no EXIF":          jpg,
		"not a JPEG":       []byte("\x89PNG\r\n\x1a\n and so on"),
		"empty":            nil,
		"cut in the block": marked[:20],
		"no orientation 9": withOrientation(t, jpg, 9, binary.BigEndian),
	} {
		if got := Orientation(data); got != 1 {
			t.Errorf("%s: read as %d, want 1", name, got)
		}
	}
}

// The four corners of a 3×2 picture, as each orientation says they are to be looked at:
// top left, top right, bottom left, bottom right, by the stored corner each one shows.
func TestTurnPutsEveryCornerWhereItIsLookedAt(t *testing.T) {
	tl, tr, bl, br := color.RGBA{255, 0, 0, 255}, color.RGBA{0, 255, 0, 255}, color.RGBA{0, 0, 255, 255}, color.RGBA{255, 255, 0, 255}
	src := image.NewRGBA(image.Rect(0, 0, 3, 2))
	src.SetRGBA(0, 0, tl)
	src.SetRGBA(2, 0, tr)
	src.SetRGBA(0, 1, bl)
	src.SetRGBA(2, 1, br)
	want := map[int][4]color.RGBA{
		1: {tl, tr, bl, br},
		2: {tr, tl, br, bl},
		3: {br, bl, tr, tl},
		4: {bl, br, tl, tr},
		5: {tl, bl, tr, br},
		6: {bl, tl, br, tr},
		7: {br, tr, bl, tl},
		8: {tr, br, tl, bl},
	}
	for o := 1; o <= 8; o++ {
		got := Turn(src, o)
		w, h := 3, 2
		if o >= 5 {
			w, h = 2, 3
		}
		if got.Rect.Dx() != w || got.Rect.Dy() != h {
			t.Errorf("orientation %d: %dx%d, want %dx%d", o, got.Rect.Dx(), got.Rect.Dy(), w, h)
			continue
		}
		corners := [4]color.RGBA{got.RGBAAt(0, 0), got.RGBAAt(w-1, 0), got.RGBAAt(0, h-1), got.RGBAAt(w-1, h-1)}
		if corners != want[o] {
			t.Errorf("orientation %d: corners %v, want %v", o, corners, want[o])
		}
	}
	if Turn(src, 1) != src || Turn(src, 0) != src || Turn(src, 9) != src {
		t.Error("a picture that needs no turn is answered as it is")
	}
}
