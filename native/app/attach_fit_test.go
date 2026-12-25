package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/cookrew/cookrew-app/native/core/upright"
)

// fitSaver is a source.Prompting that keeps what it was asked to save, and carries at most limit.
type fitSaver struct {
	source.Prompting
	limit int
	name  string
	data  []byte
}

func (f *fitSaver) AttachLimit() int { return f.limit }

func (f *fitSaver) SaveAttachment(_ context.Context, name string, data []byte) (string, error) {
	f.name, f.data = name, data
	return "/attachments/" + name, nil
}

// noisyPNG is a w×h picture PNG cannot shrink: a phone photo's worth of detail.
func noisyPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	r := rand.New(rand.NewPCG(1, 2))
	for i := range img.Pix {
		img.Pix[i] = byte(r.IntN(256))
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestSaveAttachmentFitsABigPicture(t *testing.T) {
	src := noisyPNG(t, 4000, 3000)
	pr := &fitSaver{limit: maxAttachmentBytes}
	path, err := saveAttachment(context.Background(), pr, "photo.png", src)
	if err != nil {
		t.Fatal(err)
	}
	if path != "/attachments/photo.jpg" || pr.name != "photo.jpg" {
		t.Fatalf("saved as %q at %q, want photo.jpg", pr.name, path)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(pr.data))
	if err != nil || format != "jpeg" {
		t.Fatalf("saved %q (%v), want a JPEG", format, err)
	}
	if px := cfg.Width * cfg.Height; px > imagePixels || cfg.Width < cfg.Height {
		t.Fatalf("saved %d×%d, want at most %d pixels, landscape kept", cfg.Width, cfg.Height, imagePixels)
	}
	if len(pr.data) >= len(src) {
		t.Fatalf("saved %d bytes of %d: not smaller", len(pr.data), len(src))
	}
}

func TestSaveAttachmentKeepsASmallScreenshot(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 1440, 900))
	for i := range img.Pix {
		img.Pix[i] = 0xf0
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	pr := &fitSaver{limit: maxAttachmentBytes}
	if _, err := saveAttachment(context.Background(), pr, "shot.png", buf.Bytes()); err != nil {
		t.Fatal(err)
	}
	if pr.name != "shot.png" || !bytes.Equal(pr.data, buf.Bytes()) {
		t.Fatalf("a small screenshot was changed: saved %q, %d bytes", pr.name, len(pr.data))
	}
}

func TestSaveAttachmentClearLandsOnWhite(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 3000, 3000)) // all transparent
	img.Set(0, 0, color.NRGBA{A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	// One byte less than it is: a road it does not fit makes it a JPEG whatever the size.
	name, data := fitPicture("clear.png", buf.Bytes(), buf.Len()-1)
	if name != "clear.jpg" {
		t.Fatalf("fitted as %q, want clear.jpg", name)
	}
	got, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if r, g, b, _ := got.At(got.Bounds().Dx()/2, got.Bounds().Dy()/2).RGBA(); r>>8 < 250 || g>>8 < 250 || b>>8 < 250 {
		t.Fatalf("a clear pixel came out %d,%d,%d, want white", r>>8, g>>8, b>>8)
	}
}

// TestSaveAttachmentSaysTheFileIsTooBig is the owner's 12-10 error: a file past what the owner
// link carries is refused in its own words before a byte goes, not as an over-long frame.
func TestSaveAttachmentSaysTheFileIsTooBig(t *testing.T) {
	pr := &fitSaver{limit: 1000}
	_, err := saveAttachment(context.Background(), pr, "clip.mov", make([]byte, 2*1024*1024))
	if err == nil || !strings.Contains(err.Error(), "clip.mov is 2 MB") || strings.Contains(err.Error(), "frame") {
		t.Fatalf("err = %v, want the file named with its size", err)
	}
	if pr.data != nil {
		t.Fatal("a refused file was still sent")
	}
}

func TestPlanImageKeepsATallScreenshotReadable(t *testing.T) {
	p := planImage(5<<20, 1170, 12000, maxAttachmentBytes)
	if p.keep || p.width != 1080 {
		t.Fatalf("plan = %+v, want the short side held at 1080", p)
	}
}

func TestOwnerAttachLimitFitsOneLine(t *testing.T) {
	limit := (&source.Owner{}).AttachLimit()
	if b64 := (limit + 2) / 3 * 4; b64 >= 64*1024*1024 || limit < 40*1024*1024 {
		t.Fatalf("limit %d → %d base64 bytes; want under the 64 MB line and over 40 MB", limit, b64)
	}
}

// sidewaysPhoto is a phone's photo held upright: 64×48 as the sensor lies, its EXIF saying
// "turn me a quarter clockwise" (6), red at the stored top left and blue at the stored bottom left.
func sidewaysPhoto(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 64, 48))
	for y := 0; y < 48; y++ {
		for x := 0; x < 64; x++ {
			c := color.RGBA{A: 255}
			switch {
			case x < 32 && y < 24:
				c.R = 255
			case x < 32:
				c.B = 255
			default:
				c.G = 255
			}
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	jpg := buf.Bytes()
	// APP1 "Exif", big-endian TIFF, one entry: orientation (0x0112, SHORT) = 6.
	exif := []byte{0xFF, 0xE1, 0, 34, 'E', 'x', 'i', 'f', 0, 0, 'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0}
	return append(append(append([]byte{}, jpg[:2]...), exif...), jpg[2:]...)
}

// A photo made smaller is written again without its EXIF, so it is turned first: the agent
// got a phone's upright photo on its side while the file itself looked right in every viewer.
func TestSaveAttachmentKeepsAPhotoUpright(t *testing.T) {
	photo := sidewaysPhoto(t)
	if upright.Orientation(photo) != 6 {
		t.Fatal("the test's photo does not say it is turned")
	}
	name, data := fitPicture("IMG_0001.jpg", photo, len(photo)-1)
	if name != "IMG_0001.jpg" || bytes.Equal(data, photo) {
		t.Fatalf("the photo was not written again: %s, %d bytes", name, len(data))
	}
	got, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if b := got.Bounds(); b.Dx() != 48 || b.Dy() != 64 {
		t.Fatalf("sent %dx%d, want it upright at 48x64", b.Dx(), b.Dy())
	}
	if upright.Orientation(data) != 1 {
		t.Fatal("the sent photo still says it is to be turned: a reader that honours it turns it twice")
	}
	// Looked at upright: the stored bottom left (blue) is the top left, the stored top left (red) the top right.
	near := func(x, y int, want color.RGBA) {
		t.Helper()
		r, g, b, _ := got.At(x, y).RGBA()
		if d := abs(int(r>>8)-int(want.R)) + abs(int(g>>8)-int(want.G)) + abs(int(b>>8)-int(want.B)); d > 90 {
			t.Errorf("at %d,%d: %d,%d,%d, want about %v", x, y, r>>8, g>>8, b>>8, want)
		}
	}
	near(8, 8, color.RGBA{B: 255})
	near(40, 8, color.RGBA{R: 255})
	near(24, 56, color.RGBA{G: 255})
}
