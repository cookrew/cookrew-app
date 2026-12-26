package h264dec

import (
	"encoding/binary"
	"encoding/hex"
	"image/color"
	"testing"
)

// Parameter sets VideoToolbox wrote (ffmpeg h264_videotoolbox, 12-20), with the
// size ffprobe reads from the same stream.
func TestSPSSizeOfRealStreams(t *testing.T) {
	for _, c := range []struct {
		sps  string
		w, h int
	}{
		{"2742000bab4186f043a0", 128, 96},        // Baseline
		{"274d001eab40b825fc88", 368, 586},       // Main, cropped from 368x592
		{"2764001fac56805005b9", 1280, 720},      // High
		{"27640032ac56804a0141e4b4", 1178, 2556}, // High, cropped both ways
		{"27640032ac568051015fe4b4", 1290, 2796}, // High, a 3x phone's whole screen
	} {
		raw, err := hex.DecodeString(c.sps)
		if err != nil {
			t.Fatal(err)
		}
		w, h, ok := spsSize(raw)
		if !ok || w != c.w || h != c.h {
			t.Errorf("spsSize(%s) = %dx%d %v, want %dx%d", c.sps, w, h, ok, c.w, c.h)
		}
	}
	for _, bad := range [][]byte{nil, {0x27}, {0x28, 1, 2, 3}, {0x27, 0x64, 0, 0x32}} {
		if _, _, ok := spsSize(bad); ok {
			t.Errorf("spsSize(% x) took what is no SPS", bad)
		}
	}
}

func TestRBSPDropsEmulationPrevention(t *testing.T) {
	got := rbsp([]byte{1, 0, 0, 3, 1, 0, 0, 3, 0, 0, 3})
	want := []byte{1, 0, 0, 1, 0, 0, 0, 0}
	if string(got) != string(want) {
		t.Fatalf("rbsp = % x, want % x", got, want)
	}
}

// A 4x4 frame whose left half is red and right half blue (BT.709, video
// range), with a 2x2 crop across the seam: the same picture from each layout.
const (
	redY, redU, redV    = 63, 102, 240
	blueY, blueU, blueV = 32, 240, 118
)

func near(a, b uint8) bool { return int(a)-int(b) <= 3 && int(b)-int(a) <= 3 }

func checkSeam(t *testing.T, name string, buf []byte, l yuvLayout) {
	t.Helper()
	img, err := yuvToRGBA(buf, l)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if b := img.Bounds(); b.Dx() != 2 || b.Dy() != 2 {
		t.Fatalf("%s: a %v picture, want 2x2", name, b)
	}
	for y := 0; y < 2; y++ {
		for x, want := range []color.RGBA{{255, 0, 0, 255}, {0, 0, 255, 255}} {
			got := img.RGBAAt(x, y)
			if !near(got.R, want.R) || !near(got.G, want.G) || !near(got.B, want.B) || got.A != 255 {
				t.Errorf("%s: pixel %d,%d = %v, want %v", name, x, y, got, want)
			}
		}
	}
}

func TestYUVToRGBAReadsEachLayout(t *testing.T) {
	const stride, slice = 8, 6 // rows wider and taller than the 4x4 frame, as a codec pads them
	crop := yuvLayout{Width: 4, Height: 4, Stride: stride, SliceHeight: slice, CropLeft: 1, CropTop: 1, CropRight: 2, CropBottom: 2, Cropped: true}
	luma := func(buf []byte) {
		for y := 0; y < 4; y++ {
			for x := 0; x < 4; x++ {
				buf[y*stride+x] = redY
				if x >= 2 {
					buf[y*stride+x] = blueY
				}
			}
		}
	}

	semi := make([]byte, stride*slice+stride*slice/2)
	luma(semi)
	for cy := 0; cy < 2; cy++ {
		at := stride*slice + cy*stride
		semi[at], semi[at+1], semi[at+2], semi[at+3] = redU, redV, blueU, blueV
	}
	for _, format := range []int{yuvSemiPlanar, yuvPackedSemiPlanar, yuvQcomSemiPlanar, yuvQcomSemiPlanar32, yuvTISemiPlanar} {
		l := crop
		l.Format = format
		checkSeam(t, "semi-planar", semi, l)
	}

	cstride := stride / 2
	planar := make([]byte, stride*slice+2*cstride*(slice/2))
	luma(planar)
	for cy := 0; cy < 2; cy++ {
		u, v := stride*slice+cy*cstride, stride*slice+cstride*(slice/2)+cy*cstride
		planar[u], planar[u+1], planar[v], planar[v+1] = redU, blueU, redV, blueV
	}
	l := crop
	l.Format = yuvPlanar
	checkSeam(t, "planar", planar, l)

	// The same semi-planar bytes told by image-data with V before U in each pair's place swapped
	// (NV21's order): the planes are where the image says, whatever the format number is.
	nv21 := append([]byte(nil), semi...)
	for at := stride * slice; at+1 < len(nv21); at += 2 {
		nv21[at], nv21[at+1] = nv21[at+1], nv21[at]
	}
	image := make([]byte, mediaImage2Size)
	for i, v := range []int32{mediaImageYUV, 3, 4, 4, 8, 8,
		0, 1, stride, 1, 1,
		stride*slice + 1, 2, stride, 2, 2,
		stride * slice, 2, stride, 2, 2} {
		binary.LittleEndian.PutUint32(image[i*4:], uint32(v))
	}
	checkSeam(t, "image-data", nv21, yuvLayout{Image: image, Format: 0x7F420888, Width: 4, Height: 4, CropLeft: 1, CropTop: 1, CropRight: 2, CropBottom: 2, Cropped: true})

	// A crop that does not fit the image is not applied: the whole frame is the picture.
	whole, err := yuvToRGBA(nv21, yuvLayout{Image: image, CropLeft: 0, CropTop: 0, CropRight: 99, CropBottom: 99, Cropped: true})
	if err != nil || whole.Bounds().Dx() != 4 || whole.Bounds().Dy() != 4 {
		t.Fatalf("a crop past the frame: %v %v", whole, err)
	}
}

func TestYUVToRGBARefusesWhatItCannotRead(t *testing.T) {
	buf := make([]byte, 8*6*3/2)
	for name, l := range map[string]yuvLayout{
		"an unknown format":      {Format: 0x7F420888, Width: 4, Height: 4},
		"no format":              {Width: 4, Height: 4},
		"a frame past its rows":  {Format: yuvSemiPlanar, Width: 16, Height: 4, Stride: 8, SliceHeight: 6},
		"a frame past the bytes": {Format: yuvSemiPlanar, Width: 8, Height: 16},
		"no size":                {Format: yuvPlanar},
		"too large":              {Format: yuvPlanar, Width: yuvMaxSide + 1, Height: 2},
	} {
		if img, err := yuvToRGBA(buf, l); err == nil {
			t.Errorf("%s made a picture: %v", name, img.Bounds())
		}
	}
	// An image-data of another kind (not 8-bit YUV) falls back to the format number.
	other := make([]byte, mediaImage2Size)
	binary.LittleEndian.PutUint32(other, 3)
	if _, err := yuvToRGBA(buf, yuvLayout{Image: other, Format: 0x7F420888, Width: 4, Height: 4}); err == nil {
		t.Error("an RGB image-data with an unknown format made a picture")
	}
	// A plane the image puts past the buffer is refused, not read.
	far := make([]byte, mediaImage2Size)
	for i, v := range []int32{mediaImageYUV, 3, 4, 4, 8, 8, 0, 1, 8, 1, 1, 1 << 20, 2, 8, 2, 2, 48, 2, 8, 2, 2} {
		binary.LittleEndian.PutUint32(far[i*4:], uint32(v))
	}
	if _, err := yuvToRGBA(buf, yuvLayout{Image: far}); err == nil {
		t.Error("a plane past the buffer was read")
	}
}

// A phone's picture made of the decoder's bytes, at the size a 368x638 view asks for: what each scale costs.
func BenchmarkYUVToRGBA(b *testing.B) {
	for name, size := range map[string][2]int{"1x": {368, 638}, "1.5x": {552, 958}, "2x": {736, 1276}} {
		w, h := size[0], size[1]
		buf := make([]byte, w*h*3/2)
		for i := range buf {
			buf[i] = byte(i * 7)
		}
		l := yuvLayout{Format: yuvSemiPlanar, Width: w, Height: h}
		b.Run(name, func(b *testing.B) {
			for range b.N {
				if _, err := yuvToRGBA(buf, l); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
