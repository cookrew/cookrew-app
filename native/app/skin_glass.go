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

func init() {
	skinLooks["glass"] = skinLook{
		Dark:    &skinPal{Dark: true, Paper: "#121418", Paper2: "#171a1f", Card: "#14244a", Sheet: "#182b55", Ink: "#eef1f6", Ink2: "#c5ccd9", Mute: "#8f9ab0", Faint: "#34405e", Signal: "#ff4f5e", Good: "#4fd68a", Warn: "#f2d338", Blue: "#7fa8ff", AI: "#b9a2ff", Media: "#ff8fb0", Dev: "#5fd3e6"},
		Display: faceMono,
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

// wearClear is the frame's decision, once: the window has a material behind it and the
// theme's terminal is glass. View sets k.Clear from it; nothing else asks c.Vibrancy().
func wearClear(c *ui.Context, k Ink) bool {
	return k.VI != nil && k.VI.Chrome.Terminal == "glass" && c.Vibrancy()
}

// glassWear is whether the worn theme is glass and its window clear.
func (k Ink) glassWear() bool { return k.Clear && k.VI != nil && k.VI.Chrome.Terminal == "glass" }

// tinted is c at a fraction of its alpha, as a glass surface lets the material through.
func tinted(c ui.Color, a float64) ui.Color {
	c.A = uint8(math.Round(a * 255))
	return c
}

// GlassCard is a card's fill: the material-tinted card on glass, else the card itself.
func (k Ink) GlassCard() ui.Color {
	if k.glassWear() {
		if s, ok := k.VI.Surfaces["card"]; ok {
			return tinted(k.Card, s.Tint)
		}
	}
	return k.Card
}

// GlassSheet is a sheet's fill: the material-tinted card at its own layer's tint.
func (k Ink) GlassSheet() ui.Color {
	if k.glassWear() {
		if s, ok := k.VI.Surfaces["sheet"]; ok {
			return tinted(k.Card, s.Tint)
		}
	}
	return k.Card
}

// Frame is the solid chrome a clear glass window keeps: the title strip and the status
// line stay paper while the stage lets the material through.
func (k Ink) Frame() ui.Color {
	if k.glassWear() {
		return k.Paper2
	}
	return k.Paper
}

// GlassPaper is the root's fill: nothing at all over the material, else the paper.
func (k Ink) GlassPaper() ui.Color {
	if k.glassWear() {
		return ui.Transparent
	}
	return k.Paper
}

// glassOf is the sheet's glass from the VI (shared/skins.ts · SkinVI): its card layer's
// tint and blur, the sheet's radius, and the corner mark. nil when the theme is not glass.
func glassOf(k Ink) (tint float64, blur, radius float32, mark *skinVIMark) {
	if k.VI == nil || k.VI.Chrome.Terminal != "glass" {
		return 0, 0, 0, nil
	}
	card, ok := k.VI.Surfaces["card"]
	if !ok {
		return 0, 0, 0, nil
	}
	return card.Tint, float32(card.Blur), float32(k.VI.Shape.Radius), k.VI.Shape.Mark
}

// glassSheet makes sheet the glass the VI describes over what is under it: blurred,
// tinted by the card colour, the accent's brackets at its corners (shape.mark).
func glassSheet(sheet ui.Element, k Ink) ui.Element {
	tintA, blur, radius, mark := glassOf(k)
	tint := k.Card
	tint.A = uint8(math.Round(tintA * 255))
	return sheet.Radius(radius).Material(glass.Blur{Radius: blur}).
		Draw(func(p *ui.Painter, r ui.Rect) {
			p.FillRadii(r, [4]float32{radius, radius, radius, radius}, tint)
		}).
		DrawOver(func(p *ui.Painter, r ui.Rect) {
			if mark != nil {
				cornerMarks(p, r, k.Gold, float32(mark.Arm), float32(mark.Thickness))
			}
		})
}
