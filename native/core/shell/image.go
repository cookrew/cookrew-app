package shell

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png" // an adb phone's screen comes as PNG

	"golang.org/x/image/draw"
)

// Fit is a frame's work the daemon cannot do (use-instances.ts · encodeJpeg):
// it has no image codec, so a screen or phone frame is decoded, cut, fitted
// and made JPEG here.
type Fit struct {
	// Crop is a fraction of the picture (0..1); nil keeps all of it.
	Crop    *Rect
	MaxSide int
	Quality int
}

// fitJPEG decodes a JPEG or PNG, cuts Crop out of it, fits its long side to
// MaxSide and answers a JPEG with its size. The system's codec first where
// there is one (image_darwin.go); Go's own, which reads anything, otherwise.
func fitJPEG(src []byte, f Fit) ([]byte, int, int, error) {
	if out, w, h, ok := systemFit(src, f); ok {
		return out, w, h, nil
	}
	return goFit(src, f)
}

// fitArea is the part of a picture of bounds b that Crop names, and the size
// it is drawn at: both codecs cut and size a frame by this one rule.
func fitArea(b image.Rectangle, f Fit) (image.Rectangle, int, int, error) {
	area := b
	if f.Crop != nil {
		w, h := float64(b.Dx()), float64(b.Dy())
		x0, y0 := b.Min.X+round(f.Crop.X*w), b.Min.Y+round(f.Crop.Y*h)
		area = image.Rect(x0, y0, x0+max(1, round(f.Crop.W*w)), y0+max(1, round(f.Crop.H*h))).Intersect(b)
		if area.Empty() {
			return area, 0, 0, fmt.Errorf("shell: the area %v is outside the picture", *f.Crop)
		}
	}
	w, h := area.Dx(), area.Dy()
	if f.MaxSide > 0 && max(w, h) > f.MaxSide {
		k := float64(f.MaxSide) / float64(max(w, h))
		w, h = max(1, round(float64(w)*k)), max(1, round(float64(h)*k))
	}
	return area, w, h, nil
}

func fitQuality(q int) int {
	if q <= 0 || q > 100 {
		return 70
	}
	return q
}

// goFit is fitJPEG in pure Go.
func goFit(src []byte, f Fit) ([]byte, int, int, error) {
	img, _, err := image.Decode(bytes.NewReader(src))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("the captured image could not be read: %w", err)
	}
	b := img.Bounds()
	area, w, h, err := fitArea(b, f)
	if err != nil {
		return nil, 0, 0, err
	}
	img = onWhite(img)
	var out image.Image
	if w == area.Dx() && h == area.Dy() && area == b {
		out = img
	} else {
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		// A live frame: approximate bilinear keeps text readable and costs a fraction of CatmullRom.
		draw.ApproxBiLinear.Scale(dst, dst.Bounds(), img, area, draw.Src, nil)
		out = dst
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: fitQuality(f.Quality)}); err != nil {
		return nil, 0, 0, err
	}
	return buf.Bytes(), w, h, nil
}

// onWhite is a picture with nothing to see through: a JPEG has no transparency, and what showed
// through would be black. An opaque one is itself.
func onWhite(img image.Image) image.Image {
	if o, ok := img.(interface{ Opaque() bool }); !ok || o.Opaque() {
		return img
	}
	dst := image.NewRGBA(img.Bounds())
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(dst, dst.Bounds(), img, img.Bounds().Min, draw.Over)
	return dst
}

// fitImage answers `$shell:image` · {op: "jpeg", bytes, crop?, maxSide, quality?}.
func (b *Bridge) fitImage(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	if op := str(m["op"]); op != "jpeg" {
		return nil, fmt.Errorf("shell: no image op %q", op)
	}
	src, _ := m["bytes"].([]byte)
	if len(src) == 0 {
		return nil, fmt.Errorf("the captured image could not be read: it is empty")
	}
	f := Fit{MaxSide: num(m["maxSide"], 0), Quality: num(m["quality"], 70)}
	if r, ok := m["crop"].(map[string]any); ok {
		f.Crop = &Rect{X: dec(r["x"]), Y: dec(r["y"]), W: dec(r["width"]), H: dec(r["height"])}
	}
	jpg, w, h, err := fitJPEG(src, f)
	if err != nil {
		return nil, err
	}
	return map[string]any{"jpeg": jpg, "width": w, "height": h}, nil
}

func round(f float64) int {
	if f < 0 {
		return int(f - 0.5)
	}
	return int(f + 0.5)
}
