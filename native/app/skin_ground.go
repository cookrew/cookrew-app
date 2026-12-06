package app

import (
	"fmt"
	"image"
	"image/draw"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/egoist/mygo/ui"
)

// THE SKIN'S GROUND: the texture skin-look.ts lays on the overview
// (`.zv-overview`, layered(texture, true)), over the paper and its grain.
// Each CSS layer is read as the renderer writes it (skin_look.go builds the
// same strings, value for value), turned into an SVG at its size, drawn once
// off the UI thread and laid over the others, last layer first, as CSS
// stacks background images. One bitmap per skin, scheme and size.

type groundKey struct {
	id      string
	night   bool
	w, h    int     // device pixels
	scale   float32 // device pixels per DIP
	vmaxDIP float64 // the window's larger side, for the glows' vmax
}

var (
	groundMu      sync.Mutex
	groundDone    = map[groundKey]*image.RGBA{}
	groundBitmaps = map[groundKey]*ui.Bitmap{}
	groundBusy    = map[groundKey]bool{}
	groundOrder   []groundKey
)

// SkinGround is the texture over the paper for skin id, w×h DIPs at scale, or
// nil while it is being drawn (or for a skin with no drawn texture). ready
// is told once a texture that was not ready is.
func SkinGround(id string, night bool, w, h float32, scale float32, vmax float64, ready func()) *ui.Bitmap {
	if !isDrawnSkin(id) || id == "poi" || w <= 0 || h <= 0 {
		return nil
	}
	k := groundKey{id, night, int(w*scale + 0.5), int(h*scale + 0.5), scale, vmax}
	groundMu.Lock()
	defer groundMu.Unlock()
	if b, ok := groundBitmaps[k]; ok {
		return b
	}
	if img, ok := groundDone[k]; ok {
		b := ui.NewBitmap(img)
		groundBitmaps[k] = b
		delete(groundDone, k)
		return b
	}
	if !groundBusy[k] {
		groundBusy[k] = true
		go func() {
			img := drawGround(k)
			groundMu.Lock()
			delete(groundBusy, k)
			groundDone[k] = img
			groundOrder = append(groundOrder, k)
			// Keep the last few sizes: a window being resized draws many.
			for len(groundOrder) > 6 {
				old := groundOrder[0]
				groundOrder = groundOrder[1:]
				delete(groundDone, old)
				delete(groundBitmaps, old)
			}
			groundMu.Unlock()
			if ready != nil {
				ready()
			}
		}()
	}
	return nil
}

func drawGround(k groundKey) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, k.w, k.h))
	layers := skinTextureOf(k.id, k.night)
	W, H := float64(k.w)/float64(k.scale), float64(k.h)/float64(k.scale)
	for i := len(layers) - 1; i >= 0; i-- {
		paintLayer(dst, layers[i], W, H, float64(k.scale), k.vmaxDIP)
	}
	return dst
}

// paintLayer draws one background layer over dst, a W×H DIP box at scale.
func paintLayer(dst *image.RGBA, l skinLayer, W, H, scale, vmax float64) {
	tw, th := layerSize(l, W, H)
	src, ok := layerSVG(l.Image, tw, th, W, H, vmax)
	if !ok || tw <= 0 || th <= 0 {
		return
	}
	pw, ph := int(math.Round(tw*scale)), int(math.Round(th*scale))
	if pw <= 0 || ph <= 0 {
		return
	}
	svg, err := ui.ParseSVG([]byte(src))
	if err != nil {
		return
	}
	tile := svg.Image(pw, ph, nil)
	x0, y0 := layerAt(l.Position, W, H, tw, th)
	px, py := int(math.Round(x0*scale)), int(math.Round(y0*scale))
	if l.Repeat == "no-repeat" {
		draw.Draw(dst, image.Rect(px, py, px+pw, py+ph), tile, image.Point{}, draw.Over)
		return
	}
	// Tiled from where the first tile lies, every way across the box.
	for px > 0 {
		px -= pw
	}
	for py > 0 {
		py -= ph
	}
	for y := py; y < dst.Bounds().Dy(); y += ph {
		for x := px; x < dst.Bounds().Dx(); x += pw {
			draw.Draw(dst, image.Rect(x, y, x+pw, y+ph), tile, image.Point{}, draw.Over)
		}
	}
}

// layerSize is background-size: "Apx Bpx", "A% B%", or auto (the box).
func layerSize(l skinLayer, W, H float64) (float64, float64) {
	f := strings.Fields(l.Size)
	if len(f) != 2 {
		return W, H
	}
	one := func(s string, of float64) float64 {
		if v, ok := strings.CutSuffix(s, "%"); ok {
			n, _ := strconv.ParseFloat(v, 64)
			return n / 100 * of
		}
		n, _ := strconv.ParseFloat(strings.TrimSuffix(s, "px"), 64)
		return n
	}
	return one(f[0], W), one(f[1], H)
}

// layerAt is background-position: keywords or "0 0".
func layerAt(pos string, W, H, tw, th float64) (float64, float64) {
	x, y := 0.0, 0.0
	for _, w := range strings.Fields(pos) {
		switch w {
		case "right":
			x = W - tw
		case "bottom":
			y = H - th
		case "center":
			// "top center" / "bottom center": the other axis is centred.
			x = (W - tw) / 2
		}
	}
	return x, y
}

var (
	rgbaRe   = regexp.MustCompile(`rgba\(([^)]*)\)`)
	circleRe = regexp.MustCompile(`^radial-gradient\(circle ([\d.]+)vmax at ([\d.]+)% ([\d.]+)%`)
)

// layerSVG is a layer's image as an SVG document drawn into tw×th DIPs.
func layerSVG(img string, tw, th, W, H, vmax float64) (string, bool) {
	head := func(vw, vh float64, aspect string) string {
		return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %g %g" width="%g" height="%g" preserveAspectRatio="%s">`, vw, vh, vw, vh, aspect)
	}
	switch {
	case strings.HasPrefix(img, `url("data:image/svg+xml,`):
		raw := strings.TrimSuffix(strings.TrimPrefix(img, `url("data:image/svg+xml,`), `")`)
		doc, err := url.PathUnescape(raw)
		if err != nil {
			return "", false
		}
		// Drawn into the layer's size, as the browser sizes an SVG image: its
		// own width and height become the size, its viewBox and aspect stay.
		// The root's only: a rect inside has a width and height of its own.
		if at := svgSizeRe.FindStringIndex(doc); at != nil {
			doc = doc[:at[0]] + fmt.Sprintf("width='%g' height='%g'", tw, th) + doc[at[1]:]
		}
		return doc, true
	case strings.HasPrefix(img, "radial-gradient(ellipse at center"):
		cs := rgbaRe.FindAllStringSubmatch(img, -1)
		if len(cs) != 3 {
			return "", false
		}
		// farthest-corner: the farthest side's ellipse grown by √2.
		cx, cy := tw/2, th/2
		return head(tw, th, "none") + fmt.Sprintf(`<defs><radialGradient id="v" gradientUnits="userSpaceOnUse" cx="%g" cy="%g" r="%g" gradientTransform="translate(%g %g) scale(1 %g) translate(%g %g)">%s%s%s</radialGradient></defs><rect width="%g" height="%g" fill="url(#v)"/></svg>`,
			cx, cy, cx*math.Sqrt2, cx, cy, th/tw, -cx, -cy, stopOf(cs[0][1], 0), stopOf(cs[1][1], 0.55), stopOf(cs[2][1], 1), tw, th), true
	case strings.HasPrefix(img, "radial-gradient(circle"):
		m := circleRe.FindStringSubmatch(img)
		cs := rgbaRe.FindAllStringSubmatch(img, -1)
		if m == nil || len(cs) != 3 {
			return "", false
		}
		f := func(s string) float64 { v, _ := strconv.ParseFloat(s, 64); return v }
		r, cx, cy := f(m[1])/100*vmax, f(m[2])/100*tw, f(m[3])/100*th
		return head(tw, th, "none") + fmt.Sprintf(`<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="%g" cy="%g" r="%g">%s%s%s</radialGradient></defs><rect width="%g" height="%g" fill="url(#g)"/></svg>`,
			cx, cy, r, stopOf(cs[0][1], 0), stopOf(cs[1][1], 0.4), stopOf(cs[2][1], 1), tw, th), true
	case strings.HasPrefix(img, "linear-gradient("), strings.HasPrefix(img, "repeating-linear-gradient("):
		return linearSVG(img, tw, th)
	}
	return "", false
}

// stopOf is an SVG stop from "r, g, b, a".
func stopOf(rgba string, at float64) string {
	p := strings.Split(rgba, ",")
	if len(p) != 4 {
		return ""
	}
	t := func(i int) string { return strings.TrimSpace(p[i]) }
	return fmt.Sprintf(`<stop offset="%g" stop-color="rgb(%s,%s,%s)" stop-opacity="%s"/>`, at, t(0), t(1), t(2), t(3))
}
