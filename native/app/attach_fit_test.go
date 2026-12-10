package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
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
