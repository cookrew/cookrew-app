package app

import "github.com/egoist/mygo/ui"

// THE WHOLE-APP VI (shared/skins.ts · SkinVI, generated into tokens.json).
// A skin may say more than its palette: square or rounded chrome, its edge,
// the focus mark, how labels are set, what the terminal sits on and what its
// glass layers are made of. Ink carries the VI so every view can ask, rather
// than each skin growing its own branch.

type skinVIMark struct {
	Arm       float64 `json:"arm"`
	Thickness float64 `json:"thickness"`
	Ink       string  `json:"ink"`
}

type skinVIShape struct {
	Square bool        `json:"square"`
	Radius float64     `json:"radius"`
	Edge   float64     `json:"edge"`
	Shadow string      `json:"shadow"`
	Mark   *skinVIMark `json:"mark"`
}

type skinVIType struct {
	Label    string  `json:"label"`
	Tracking float64 `json:"tracking"`
}

type skinVIChrome struct {
	Focus    string `json:"focus"`
	Strip    string `json:"strip"`
	Status   bool   `json:"status"`
	Terminal string `json:"terminal"`
}

type skinVIGlass struct {
	Tint     float64 `json:"tint"`
	Blur     float64 `json:"blur"`
	Saturate float64 `json:"saturate"`
}

type skinVIMotion struct {
	Material float64 `json:"material"`
	Focus    float64 `json:"focus"`
}

type skinVI struct {
	Shape    skinVIShape            `json:"shape"`
	Type     skinVIType             `json:"type"`
	Chrome   skinVIChrome           `json:"chrome"`
	Surfaces map[string]skinVIGlass `json:"surfaces"`
	Motion   skinVIMotion           `json:"motion"`
}

// skinFaceOf is a skin's face for what is named; ink and root keep the serif.
func skinFaceOf(id string) string {
	if look, ok := skinLooks[id]; ok && look.Display != "" {
		return look.Display
	}
	return Serif
}

// face is what a name is set in: the skin's own face when it declares a VI,
// else the app's serif.
func (k Ink) face() string {
	if k.VI != nil || k.isBloom() || k.isPorcelain() {
		// Pixel Bloom names in its rounded face (skin_bloom.go), Porcelain Deck in its serif
		// (skin_porcelain.go), as the renderer's --font-serif.
		return k.Face
	}
	return Serif
}

// bodyFace is what a chat bubble's own words are set in (your prompt, a reply's list
// items, a room's lines: --font-body in the renderer): the skin's own face when it
// declares a VI (Glass's mono, POI's Plex Sans), else the app's sans.
func (k Ink) bodyFace() string {
	if k.isPorcelain() {
		// Porcelain Deck: sans answers (skin_porcelain.go).
		return facePorcelainText
	}
	if k.VI != nil {
		return k.Face
	}
	return Sans
}

// squareChrome is the VI's shape rule: no circle, no radius, anywhere.
func (k Ink) squareChrome() bool { return k.VI != nil && k.VI.Shape.Square }

// R is a radius as the worn skin draws it: 0 on a square theme, and never more than the
// VI's own radius on a rounded one (Glass: 4, so a pill is a 4px-cornered key). Only
// chrome asks R; a face, an avatar or a status dot keeps its own circle.
func (k Ink) R(v float32) float32 {
	if k.squareChrome() {
		return 0
	}
	if k.VI != nil && k.VI.Shape.Radius > 0 {
		return min(v, float32(k.VI.Shape.Radius))
	}
	return v
}

// marks is the focus language: four corner marks on the one thing in focus.
func (k Ink) marks() bool { return k.VI != nil && k.VI.Chrome.Focus == "marks" }

// monoLabels is the metadata language: mono, uppercase, tracked.
func (k Ink) monoLabels() bool { return k.VI != nil && k.VI.Type.Label == "mono-upper" }

// darkStrip is the machine's status line: a dark band, not a paper card.
func (k Ink) darkStrip() bool {
	return k.VI != nil && k.VI.Chrome.Strip == "dark" && !k.machineBar() || k.isBloom()
}

// stripBG is the status strip's band: the machine's dark panel in both schemes
// (by day the ink, at night the monitor's raised black, never the light night ink).
func (k Ink) stripBG() ui.Color {
	ground, _ := k.stripColors()
	return ground
}

// stripInk is what is written on the strip: the scheme's light end.
func (k Ink) stripInk() ui.Color {
	_, ink := k.stripColors()
	return ink
}

// stopColors is a stop's pill on the bar: unlit words on the band, and the lit one.
// On a dark strip the lit stop is the theme's one accent (Gold under its on-gold ink).
func (k Ink) stopColors(lit bool) (bg, fg ui.Color) {
	switch {
	case k.machineBar() && lit:
		bg, fg, _ := k.litBlock()
		return bg, fg
	case k.machineBar():
		return ui.Transparent, k.InkSoft
	case k.darkStrip() && lit:
		return k.Gold, k.OnGold
	case k.darkStrip():
		return ui.Transparent, k.stripInk()
	case k.isPorcelain() && lit:
		// Porcelain Deck's lit stop sits in a porcelain well, ink on it (skin_porcelain.go).
		return k.Paper2, k.Ink
	case k.isPorcelain():
		return ui.Transparent, k.Muted
	case lit:
		return k.Ink, k.Paper
	}
	return ui.Transparent, k.InkSoft
}

// markInk is the corner marks' colour: the theme's one accent.
func (k Ink) markInk() ui.Color { return k.Gold }

// cornerMarks paints an L in each corner of r, as the focus marks do.
func cornerMarks(p *ui.Painter, r ui.Rect, c ui.Color, arm, thickness float32) {
	right, bottom := r.X+r.W, r.Y+r.H
	for _, bar := range []ui.Rect{
		{X: r.X, Y: r.Y, W: arm, H: thickness}, {X: r.X, Y: r.Y, W: thickness, H: arm},
		{X: right - arm, Y: r.Y, W: arm, H: thickness}, {X: right - thickness, Y: r.Y, W: thickness, H: arm},
		{X: r.X, Y: bottom - thickness, W: arm, H: thickness}, {X: r.X, Y: bottom - arm, W: thickness, H: arm},
		{X: right - arm, Y: bottom - thickness, W: arm, H: thickness}, {X: right - thickness, Y: bottom - arm, W: thickness, H: arm},
	} {
		p.Fill(bar, c, 0)
	}
}

// focusMarks draws the VI's focus frame over an element when it has the focus.
func (k Ink) focusMarks(el ui.Element, focused bool) ui.Element {
	m := k.VI
	if !focused || m == nil || m.Shape.Mark == nil || !k.marks() {
		return el
	}
	arm, thick := float32(m.Shape.Mark.Arm), float32(m.Shape.Mark.Thickness)
	return el.DrawOver(func(p *ui.Painter, r ui.Rect) {
		cornerMarks(p, r, k.markInk(), arm, thick)
	})
}

// control is a pressable button in the VI's hand: square, one 1px edge, raised.
func (k Ink) control(el ui.Element) ui.Element {
	if k.VI == nil {
		return el
	}
	el = el.Radius(0)
	if k.VI.Shape.Shadow == "none" {
		el = k.raised(el)
	}
	return el
}

// flat is the VI's shadow rule: nothing floats on a lift, edges alone say what is over what.
func (k Ink) flat() bool { return k.VI != nil && k.VI.Shape.Shadow == "none" }

// drop is a drop shadow as the worn theme allows it: none on a flat theme.
func (k Ink) drop(el ui.Element, x, y, blur, spread float32, col ui.Color) ui.Element {
	if k.flat() {
		return el
	}
	return el.Shadow(x, y, blur, spread, col)
}

// FaceR is a face's own circle (an avatar's plate, an item's coin, a face's wait ring):
// square only where the theme squares everything (POI), never capped to a chrome radius.
func (k Ink) FaceR(v float32) float32 {
	if k.squareChrome() {
		return 0
	}
	return v
}

// RF is a painter's corner radius as the worn theme draws it: 0 on a square theme.
func (k Ink) RF(r float32) float32 {
	return k.R(r)
}

// shadow is a drop shadow's colour as the worn theme allows it: none on a flat theme.
func (k Ink) shadow(c ui.Color) ui.Color {
	if k.flat() {
		return ui.Transparent
	}
	return c
}

// primaryInk is the ink on a primary (gold) fill: a VI theme's on-gold, and
// Paper's own ink as it always was (on-gold is dark where Paper's night ink is light).
func (k Ink) primaryInk() ui.Color {
	if k.VI != nil {
		return k.OnGold
	}
	return k.Ink
}

// sunken paints a field: dark top/left, light bottom/right, the VI's 1px line.
func (k Ink) sunken(el ui.Element) ui.Element {
	if k.VI == nil || k.VI.Shape.Shadow != "none" {
		return el
	}
	return el.Border(1, k.Rule).InsetShadow(1, 1, 0, 0, ui.RGBA(0, 0, 0, 0.35)).InsetShadow(-1, -1, 0, 0, ui.RGBA(255, 255, 255, 0.45))
}

// raised paints a pressable: light top/left, dark bottom/right.
func (k Ink) raised(el ui.Element) ui.Element {
	if k.VI == nil || k.VI.Shape.Shadow != "none" {
		return el
	}
	return el.Border(1, k.Rule).InsetShadow(1, 1, 0, 0, ui.RGBA(255, 255, 255, 0.5)).InsetShadow(-1, -1, 0, 0, ui.RGBA(0, 0, 0, 0.22))
}
