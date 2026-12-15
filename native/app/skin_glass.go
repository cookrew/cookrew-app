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
		Light:   &skinPal{Dark: false, Paper: "#f2f2f7", Paper2: "#e8e8ed", Card: "#ffffff", Sheet: "#ffffff", Ink: "#1d1d1f", Ink2: "#424245", Mute: "#4f4f54", Faint: "#c7c7cc", Signal: "#d70015", Good: "#1d8f3b", Warn: "#a05a00", Blue: "#007aff", AI: "#8944ab", Media: "#d6336c", Dev: "#0b7a86"},
		Dark:    &skinPal{Dark: true, Paper: "#1c1c1e", Paper2: "#232325", Card: "#2c2c2e", Sheet: "#2c2c2e", Ink: "#f5f5f7", Ink2: "#d1d1d6", Mute: "#c9c9ce", Faint: "#3a3a3c", Signal: "#ff453a", Good: "#30d158", Warn: "#ffd60a", Blue: "#0a84ff", AI: "#bf5af2", Media: "#ff375f", Dev: "#64d2ff"},
		Display: faceMono,
		Texture: func(p skinPal) []skinLayer {
			dark := p.Dark
			return append(skinBokeh([]string{p.Ink, p.Mute, p.Ink}, 10), skinVignette(skinPick(dark, "#000000", "#ffffff"), skinPickN(dark, 0.35, 0.25)))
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
	return k.VI != nil && k.VI.Chrome.Terminal == "glass" && c.Vibrancy() && !c.Preferences().ReduceTransparency
}

// glassVI is whether the worn theme's surfaces are glass at all (with or without the
// window's material behind them).
// themeAudit, when a test sets it, is told every surface that would draw through the window.
var themeAudit func(kind string)

func auditTheme(kind string) {
	if themeAudit != nil {
		themeAudit(kind)
	}
}

func (k Ink) glassVI() bool {
	return k.VI != nil && k.VI.Chrome.Terminal == "glass" && len(k.VI.Surfaces) > 0
}

// Panel makes el one of the VI's floating glass surfaces: a card, sheet, prompt or menu
// (shared/skins.ts · SkinVI.surfaces). What the frame painted under it shows through,
// blurred by the layer's blur and tinted by the card colour at its tint, on a 1px light
// edge, at the VI's radius, with the accent's corner marks. With the system's reduced
// transparency it is the opaque card under the same edge and marks. Any theme without
// glass surfaces gets el back as it was built.
//
// also paints after the panel's own fill: an element keeps only its last Draw, so a
// caller that measures or paints in one hands it here instead of chaining another.
func (k Ink) Panel(el ui.Element, role string, also ...func(p *ui.Painter, r ui.Rect)) ui.Element {
	after := func(p *ui.Painter, r ui.Rect) {
		for _, fn := range also {
			fn(p, r)
		}
	}
	if !k.glassVI() {
		if len(also) > 0 {
			el = el.Draw(after)
		}
		return el
	}
	auditTheme("material:" + role)
	s, ok := k.VI.Surfaces[role]
	if !ok {
		s = k.VI.Surfaces["card"]
	}
	radius := float32(k.VI.Shape.Radius)
	if k.VI.Shape.Square {
		radius = 0
	}
	// The marks are the signature of a floating pane (a card, a sheet, a menu). A rail or a
	// dock is chrome along an edge, and the prompt's marks are its focus (focusMarks), not
	// its edge.
	mark := k.VI.Shape.Mark
	switch role {
	case "card", "sheet", "menu":
	default:
		mark = nil
	}
	marks := func(p *ui.Painter, r ui.Rect) {
		if mark != nil {
			cornerMarks(p, r, k.markInk(), float32(mark.Arm), float32(mark.Thickness))
		}
	}
	el = el.Radius(radius)
	if k.Solid {
		return el.Border(1, glassEdge).Background(k.Card).Draw(after).DrawOver(marks)
	}
	// Apple's Liquid Glass (mygo plugins/glass): what is painted under the pane shows through
	// it, blurred and bent through its bezel, lit along a hairline rim, in the theme's tint.
	// On macOS 26 with the window's material behind it (Glass) Native asks the system for its
	// own glass, NSGlassEffectView, which samples what is under the window: the desktop and the
	// windows behind (the owner's Liquid Glass); elsewhere the shader draws the same look.
	return el.Material(glass.Glass{
		Style:   glass.Regular,
		Tint:    tinted(k.Card, s.Tint),
		Native:  k.Clear,
		Clarity: glassClarity(role),
	}).Draw(after).DrawOver(marks)
}

// glassClarity is how much a pane's material clears, by role: a sheet or a card is one of the
// big panes, clearer so what is behind it reads through; a menu or a prompt keeps the measured
// material, as AppKit's controls do (plugins/glass · paneMaterial).
func glassClarity(role string) float32 {
	switch role {
	case "card", "sheet":
		return 0.35
	}
	return 0
}

// glassEdge is the glass's 1px light rim (skin-look.ts · viRules: rgba(255,255,255,.18)).
var glassEdge = ui.RGBA(255, 255, 255, 0.18)

// note is metadata set in the VI's label language (skin-look.ts · viRules: .gs-sub,
// .skin-note, .skin-mode): mono, capitals, tracked, a step smaller, where the theme says
// mono-upper; the sans it always was elsewhere.
func (k Ink) note(c *ui.Context, text string, size float32) ui.Element {
	if !k.monoLabels() {
		return ui.Text(c, text).Font(Sans).FontSize(size)
	}
	small := size - 1.5
	tracking := float32(0.08)
	if k.VI.Type.Tracking > 0 {
		tracking = float32(k.VI.Type.Tracking)
	}
	return ui.Text(c, Caps(text)).Font(Mono).FontSize(small).LetterSpacing(small * tracking)
}

// stripColors is the frame's dark strip (the dock, the status line) and the ink on it:
// the palette's dark end, whichever side that is. A light palette (POI) sets its ink as
// the strip under paper words; a dark one (Glass) keeps its second paper under its ink —
// the ink there is light, and a light strip on a dark glass stage was a paper capsule.
func (k Ink) stripColors() (ground, ink ui.Color) {
	if k.isBloom() {
		// Pixel Bloom's bar: the black capsule in both schemes, its words white (skin_bloom.go).
		return ui.Hex(bloomPrimary), ui.Hex("#FFFFFF")
	}
	if k.Dark {
		return k.Paper2, k.Ink
	}
	return k.Ink, k.Paper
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
		auditTheme("translucent:card")
		if s, ok := k.VI.Surfaces["card"]; ok {
			return tinted(k.Card, s.Tint)
		}
	}
	return k.Card
}

// GlassSheet is a sheet's fill: the material-tinted card at its own layer's tint.
func (k Ink) GlassSheet() ui.Color {
	if k.glassWear() {
		auditTheme("translucent:sheet")
		if s, ok := k.VI.Surfaces["sheet"]; ok {
			return tinted(k.Card, s.Tint)
		}
	}
	return k.Card
}

// Spine is the ink bar down a sheet's left edge as a VI draws it: none on glass, whose
// corner marks say it is over the stage (k.Ink is light on a dark skin, a bright line).
func (k Ink) Spine() ui.Color {
	if k.glassVI() {
		return ui.Transparent
	}
	return k.Ink
}

// Inner is the fill of what lies inside a glass sheet (the chat under the head): nothing on
// glass, so the sheet's own glass is what shows; else the card it always was.
func (k Ink) Inner() ui.Color {
	if k.glassVI() {
		auditTheme("translucent:inner")
		return ui.Transparent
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
		auditTheme("translucent:root")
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
	return k.Panel(sheet, "card")
}
