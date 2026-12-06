package app

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"regexp"
	"strings"
	"sync"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

//go:embed icons.json
var iconData []byte

//go:embed brand/co-mark.svg
var markData []byte

var (
	iconsOnce sync.Once
	icons     map[string]*ui.SVG
)

// IconOf is one of the renderer's icons (parity/oracle/icons.mjs), drawn in
// the text colour; "mark" is the Co.
func IconOf(name string) *ui.SVG {
	iconsOnce.Do(func() {
		var raw map[string]string
		json.Unmarshal(iconData, &raw)
		icons = map[string]*ui.SVG{}
		for k, v := range raw {
			icons[k] = ui.MustParseSVG([]byte(v))
		}
		// The header masks the Co in the ink (header.css · .cr-mark): its black becomes the text colour.
		icons["mark"] = ui.MustParseSVG(bytes.ReplaceAll(markData, []byte(`fill="#000"`), []byte(`fill="currentColor"`)))
	})
	return icons[name]
}

// Glyph draws a stroked icon in one colour as an image: ui.Icon paints an
// icon as a mask of its shapes, which fills a glyph made of strokes only.
func Glyph(c *ui.Context, name string, col ui.Color, size float32) ui.Element {
	return ui.Image(c, glyphSVGFor(name, col, false)).Size(size, size)
}

// Glyph is the icon in this theme's hand: a square VI gives every glyph the same
// 1.5px square-ended line. Each view asks with its own Ink, so no theme drawn
// earlier, in this window or another, leaks into it.
func (k Ink) Glyph(c *ui.Context, name string, col ui.Color, size float32) ui.Element {
	return ui.Image(c, k.glyphSVG(name, col)).Size(size, size)
}

func (k Ink) glyphSVG(name string, col ui.Color) *ui.SVG {
	return glyphSVGFor(name, col, k.squareChrome())
}

var glyphCache = map[string]*ui.SVG{}

var (
	glyphWidth = regexp.MustCompile(`stroke-width="[0-9.]+"`)
	glyphRx    = regexp.MustCompile(`\br[xy]="[0-9.]+"`)
)

func squareGlyph(src string) string {
	src = strings.ReplaceAll(src, `stroke-linecap="round"`, `stroke-linecap="butt"`)
	src = strings.ReplaceAll(src, `stroke-linejoin="round"`, `stroke-linejoin="miter"`)
	src = glyphWidth.ReplaceAllString(src, `stroke-width="1.5"`)
	src = glyphRx.ReplaceAllString(src, `r="0"`)
	return src
}

func glyphSVGFor(name string, col ui.Color, square bool) *ui.SVG {
	key := fmt.Sprintf("%s/%02x%02x%02x%02x/%v", name, col.R, col.G, col.B, col.A, square)
	grainMu.Lock()
	defer grainMu.Unlock()
	if g, ok := glyphCache[key]; ok {
		return g
	}
	iconsOnce.Do(func() {})
	var raw map[string]string
	json.Unmarshal(iconData, &raw)
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	src := strings.ReplaceAll(raw[name], "currentColor", hex)
	if square {
		src = squareGlyph(src)
	}
	if col.A < 255 {
		src = strings.Replace(src, "<svg ", fmt.Sprintf(`<svg opacity="%.3f" `, float32(col.A)/255), 1)
	}
	g := ui.MustParseSVG([]byte(src))
	glyphCache[key] = g
	return g
}

// ── the paper's grain ───────────────────────────────────────────────────
//
// zoom.css paints the overview with radial-gradient(grain 1px, transparent
// 1px) at 3 px: a dot in every 3×3 cell, which the browser rasterizes again
// whenever the layer under the scene is repainted (a hundred thousand dots
// at 1180×711). Here it is one bitmap per size and colour, made once and kept
// on the GPU: a frame draws it as one quad.

type grainKey struct {
	w, h  int
	paper color.NRGBA
	grain color.NRGBA
}

var (
	grainMu    sync.Mutex
	grainCache = map[grainKey]*ui.Bitmap{}
)

func nrgba(c ui.Color) color.NRGBA { return color.NRGBA{c.R, c.G, c.B, c.A} }

// Grain is the paper with its dots, w×h DIPs at scale.
func Grain(w, h int, scale float32, paper, grain ui.Color) *ui.Bitmap {
	pw, ph := int(float32(w)*scale+0.5), int(float32(h)*scale+0.5)
	key := grainKey{pw, ph, nrgba(paper), nrgba(grain)}
	grainMu.Lock()
	defer grainMu.Unlock()
	if b, ok := grainCache[key]; ok {
		return b
	}
	img := image.NewRGBA(image.Rect(0, 0, pw, ph))
	p, g := key.paper, key.grain
	a := float32(g.A) / 255
	dot := color.RGBA{
		uint8(float32(g.R)*a + float32(p.R)*(1-a)),
		uint8(float32(g.G)*a + float32(p.G)*(1-a)),
		uint8(float32(g.B)*a + float32(p.B)*(1-a)), 255,
	}
	base := color.RGBA{p.R, p.G, p.B, 255}
	cell := 3 * scale
	for y := 0; y < ph; y++ {
		for x := 0; x < pw; x++ {
			// The gradient's 1px disc at the centre of each 3px cell: at ×1 the
			// cell's middle pixel only (as Chrome draws it), a disc at ×2 and up.
			fx := float32(x) + 0.5 - (float32(int(float32(x)/cell))+0.5)*cell
			fy := float32(y) + 0.5 - (float32(int(float32(y)/cell))+0.5)*cell
			if fx*fx+fy*fy < scale*scale {
				img.SetRGBA(x, y, dot)
			} else {
				img.SetRGBA(x, y, base)
			}
		}
	}
	b := ui.NewBitmap(img)
	grainCache[key] = b
	return b
}

// ── the workspace's ground ──────────────────────────────────────────────
//
// zoom.css · .zv-wash: a sheet of --zv-wash under a workspace's crew or its
// artifacts, as large as the level's box, fading out over 96 of its 1352×692
// px at every edge (two masks, intersected). One bitmap per size and colour.

type washKey struct {
	w, h   int
	fx, fy float32
	c      color.NRGBA
}

var washCache = map[washKey]*ui.Bitmap{}

// washFade is the mask's ramp: 0, .16, .5, .84, 1 at 0, 24, 48, 72, 96 px.
func washFade(d float32) float32 {
	stops := []float32{0, 0.16, 0.5, 0.84, 1}
	if d <= 0 {
		return 0
	}
	if d >= 96 {
		return 1
	}
	i := int(d / 24)
	t := (d - float32(i)*24) / 24
	return stops[i] + (stops[i+1]-stops[i])*t
}

// Wash is the ground w×h px, its edges' fades fx and fy px wide (96 of the
// sheet's own px, as it is scaled), in wash at opacity.
func Wash(w, h int, fx, fy float32, wash ui.Color, opacity float32) *ui.Bitmap {
	c := nrgba(wash)
	c.A = uint8(float32(c.A)*opacity + 0.5)
	key := washKey{w, h, fx, fy, c}
	grainMu.Lock()
	defer grainMu.Unlock()
	if b, ok := washCache[key]; ok {
		return b
	}
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		my := washFade(min(float32(y)+0.5, float32(h)-float32(y)-0.5) * 96 / fy)
		for x := 0; x < w; x++ {
			mx := washFade(min(float32(x)+0.5, float32(w)-float32(x)-0.5) * 96 / fx)
			img.SetNRGBA(x, y, color.NRGBA{c.R, c.G, c.B, uint8(float32(c.A)*mx*my + 0.5)})
		}
	}
	b := ui.NewBitmap(img)
	washCache[key] = b
	return b
}

// ground lays the wash under a level's box (scene units) through a camera.
func ground(c *ui.Context, k Ink, K cam, b zoom.Box, opacity float32) {
	// The wash is 1352 × 692 with its edges faded, scaled so its 1200 × 540
	// middle is the box (zoom.css · .zv-wash; zoom-frame.ts · WASH): it reaches
	// past the box on every side.
	ew, eh := b.W*1352/1200, b.H*692/540
	w, h := K.L(ew), K.L(eh)
	fx, fy := K.L(96*ew/1352), K.L(96*eh/692)
	At(ui.Box(c).Size(w, h).Draw(func(p *ui.Painter, r ui.Rect) {
		pw, ph, pfx, pfy := washPixels(r.W*p.Scale(), r.H*p.Scale(), fx*p.Scale(), fy*p.Scale())
		p.Image(Wash(pw, ph, pfx, pfy, k.Wash, opacity), r, ui.FillBox)
	}), K.X(-ew/2), K.Y(b.CY-eh/2))
}

// washMax is the longest side a wash is made at. The artifacts stop's ground is
// as tall as its whole grid: at the box's own device pixels a few hundred
// artifacts in a big window made a texture past Metal's 16384, and Metal aborts
// the app on one. A soft fade loses nothing made smaller and stretched over the box.
const washMax = 2048

// washPixels is the wash's bitmap for a box w×h device px with fades fx, fy:
// the same size when it fits washMax, else scaled down as a whole, the fades with it.
func washPixels(w, h, fx, fy float32) (pw, ph int, pfx, pfy float32) {
	k := float32(1)
	if long := max(w, h); long > washMax {
		k = washMax / long
	}
	return max(1, int(w*k+0.5)), max(1, int(h*k+0.5)), fx * k, fy * k
}

// ── small helpers ───────────────────────────────────────────────────────

// At places an element at a point of its parent (top left), in DIPs.
func At(e ui.Element, x, y float64) ui.Element {
	return e.Absolute().Left(float32(x)).Top(float32(y))
}

// Caps is the renderer's text-transform: uppercase.
func Caps(s string) string { return strings.ToUpper(s) }

func f32(v float64) float32 { return float32(v) }
