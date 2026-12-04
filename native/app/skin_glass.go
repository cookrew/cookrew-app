package app

import (
	"math"
	"strconv"

	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/ui"
)

// THE GLASS SKIN (skin-look.ts · LOOKS.glass, Glass, glassRules): the agent's
// sheet is glass. What the stage painted under it shows through, blurred
// (glass.Blur, the renderer's backdrop-filter), under a tint of the card
// colour; the theme colour's brackets mark its corners; and the live
// terminal paints no ground of its own, so its words sit on the glass.

// skinGlass is skin-look.ts · Glass.
type skinGlass struct {
	Tint   float64 // how much of the card colour tints the glass, 0 to 1
	Blur   float64 // how far what is under it blurs, in DIPs (CSS blur())
	Radius float64 // the sheet's corner radius, a terminal window's
}

func init() {
	skinLooks["glass"] = skinLook{
		Dark:    &skinPal{Dark: true, Paper: "#121418", Paper2: "#171a1f", Card: "#14244a", Sheet: "#182b55", Ink: "#eef1f6", Ink2: "#c5ccd9", Mute: "#8f9ab0", Faint: "#34405e", Signal: "#ff4f5e", Good: "#4fd68a", Warn: "#f2d338", Blue: "#7fa8ff", AI: "#b9a2ff", Media: "#ff8fb0", Dev: "#5fd3e6"},
		Display: faceMono,
		Glass:   &skinGlass{Tint: 0.6, Blur: 22, Radius: 4},
		Texture: func(p skinPal) []skinLayer {
			return append(skinBokeh([]string{p.Warn, p.Blue, p.Ink, p.Dev}, 14), skinVignette("#000000", 0.5))
		},
	}
}

// skinBokeh is bokeh: lights out of focus behind the glass, soft discs scattered the same on every boot.
func skinBokeh(colors []string, count int) []skinLayer {
	out := make([]skinLayer, 0, count)
	for i := 0; i < count; i++ {
		x := jsNum(jsRound(skinHash(4*i+40)*100)) + "%"
		y := jsNum(jsRound(skinHash(4*i+41)*100)) + "%"
		reach := strconv.Itoa(4+int(math.Floor(skinHash(4*i+42)*6))) + "vmax"
		a := 0.14 + 0.02*math.Floor(skinHash(4*i+43)*8)
		out = append(out, skinGlowAt(x, y, reach, colors[i%len(colors)], a))
	}
	return out
}

// skinGlassOf is skinGlass(id): the glass a skin's agent sheet is made of, nil for paper.
func skinGlassOf(id string) *skinGlass {
	if look, ok := skinLooks[id]; ok {
		return look.Glass
	}
	return nil
}

// glassBracket is how far each arm of a corner's bracket runs, and how thick it is (glassRules · 18px 2px).
const (
	glassArm   = 18
	glassThick = 2
)

// glassSheet makes sheet the glass g over what is under it: blurred, tinted by
// the card colour, the theme colour's brackets at its corners.
func glassSheet(sheet ui.Element, g *skinGlass, k Ink) ui.Element {
	radius := float32(g.Radius)
	tint := k.Card
	tint.A = uint8(math.Round(g.Tint * 255))
	return sheet.Radius(radius).Material(glass.Blur{Radius: float32(g.Blur)}).
		Draw(func(p *ui.Painter, r ui.Rect) {
			p.FillRadii(r, [4]float32{radius, radius, radius, radius}, tint)
		}).
		DrawOver(func(p *ui.Painter, r ui.Rect) { glassBrackets(p, r, k.Gold) })
}

// glassBrackets paints an L in each corner of r, its arms along the edges.
func glassBrackets(p *ui.Painter, r ui.Rect, c ui.Color) {
	const arm, t = glassArm, glassThick
	right, bottom := r.X+r.W, r.Y+r.H
	for _, bar := range []ui.Rect{
		{X: r.X, Y: r.Y, W: arm, H: t}, {X: r.X, Y: r.Y, W: t, H: arm},
		{X: right - arm, Y: r.Y, W: arm, H: t}, {X: right - t, Y: r.Y, W: t, H: arm},
		{X: r.X, Y: bottom - t, W: arm, H: t}, {X: r.X, Y: bottom - arm, W: t, H: arm},
		{X: right - arm, Y: bottom - t, W: arm, H: t}, {X: right - t, Y: bottom - arm, W: t, H: arm},
	} {
		p.Fill(bar, c, 0)
	}
}
