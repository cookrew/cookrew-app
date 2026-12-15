package app

import "github.com/egoist/mygo/ui"

// PORCELAIN DECK (shared/porcelain-deck.ts, DESIGN.md at the repo root): warm
// porcelain from edge to edge, white hairline cards, serif names, a soft grey
// bubble the agent speaks in, black and outlined pills, a floating white tab
// capsule whose lit stop sits in a porcelain well. Every value is the shared
// file's; the oracle (skin_look_oracle_test.go) holds the palettes to the
// renderer's, value for value.

const (
	porcelainPrimary = "#111111"
	porcelainAccent  = "#D9714E"
	// PORCELAIN_RADIUS: the card's and the bubble's corners.
	porcelainCardRadius   = 26
	porcelainBubbleRadius = 22
	facePorcelain         = "ui-serif, 'New York', 'Iowan Old Style', Literata, 'Songti SC', serif"
	facePorcelainText     = "-apple-system, 'SF Pro Text', Inter, 'PingFang SC', system-ui, sans-serif"
)

// PORCELAIN_PALETTE: canvas, well, white surface, ink and the chips' inks for status.
var (
	porcelainLight = skinPal{Dark: false, Paper: "#F7F5F0", Paper2: "#EFEDE8", Card: "#FFFFFF", Sheet: "#FFFFFF",
		Ink: porcelainPrimary, Ink2: "#2B2A27", Mute: "#6E6C67", Faint: "#A3A09A",
		Signal: porcelainAccent, Good: "#3F5A38", Warn: "#7A5A12", Blue: "#454A6B", AI: "#454A6B", Media: "#7A5A12", Dev: "#3F5A38"}
	porcelainDark = skinPal{Dark: true, Paper: "#161513", Paper2: "#2E2C29", Card: "#211F1C", Sheet: "#211F1C",
		Ink: "#F4F2ED", Ink2: "#E2DFD8", Mute: "#9D9992", Faint: "#6C6964",
		Signal: "#E0805E", Good: "#BFD3B5", Warn: "#F1D58A", Blue: "#C5C8E0", AI: "#C5C8E0", Media: "#F1D58A", Dev: "#BFD3B5"}
)

// porcelainColors is PORCELAIN_COLORS' share the views read beyond the palette.
type porcelainColors struct {
	Bubble, Well, Hairline, HairlineSoft, Solid, OnSolid string
	WashRGB                                              [3]uint8
	WashA                                                float32
}

var (
	porcelainDay   = porcelainColors{Bubble: "#ECEAE5", Well: "#EFEDE8", Hairline: "#DAD7D0", HairlineSoft: "#E6E3DD", Solid: porcelainPrimary, OnSolid: "#FFFFFF", WashRGB: [3]uint8{17, 17, 17}, WashA: 0.04}
	porcelainNight = porcelainColors{Bubble: "#2B2926", Well: "#2E2C29", Hairline: "#3A3733", HairlineSoft: "#302D2A", Solid: "#F4F2ED", OnSolid: "#161513", WashRGB: [3]uint8{244, 242, 237}, WashA: 0.05}
)

func init() {
	// In the picker's order: after Pixel Bloom, before Root (shared/skins.ts · SKINS).
	at := len(skinCatalog) - 1
	entry := skinInfo{ID: "porcelain", Name: "Porcelain Deck", Zh: "瓷卡", Note: "Warm porcelain, white hairline cards, serif questions and one black pill", Mode: "both", Accent: porcelainPrimary}
	skinCatalog = append(skinCatalog[:at:at], entry, skinCatalog[at])
	skinLooks["porcelain"] = skinLook{
		Light:   &porcelainLight,
		Dark:    &porcelainDark,
		Display: facePorcelain,
		Body:    facePorcelainText,
		Texture: func(p skinPal) []skinLayer { return []skinLayer{porcelainCanvas(p.Dark)} },
	}
}

// isPorcelain is whether this ink is Porcelain Deck's.
func (k Ink) isPorcelain() bool { return k.Skin == "porcelain" }

func (k Ink) porcelain() porcelainColors {
	if k.Dark {
		return porcelainNight
	}
	return porcelainDay
}

// porcelainFills is porcelain-deck.ts · tokenRules: the solid pill is black with a white word
// (turned over at night), selection is the well, and the hairlines are the card's own.
func (k Ink) porcelainFills() Ink {
	if !k.isPorcelain() {
		return k
	}
	p := k.porcelain()
	k.Gold, k.OnGold, k.GoldSoft = ui.Hex(p.Solid), ui.Hex(p.OnSolid), ui.Hex(p.Well)
	k.Hair, k.Hair2 = ui.Hex(p.HairlineSoft), ui.Hex(p.Hairline)
	// The wash under a workspace's crew is a breath of ink, not a grey sheet (porcelain-deck.ts · --sumi-wash).
	k.Wash = ui.RGBA(p.WashRGB[0], p.WashRGB[1], p.WashRGB[2], p.WashA)
	return k.porcelainGrain()
}

// dockRadius is the phone bar's corner: a full capsule under Porcelain Deck, else 22.
func (k Ink) dockRadius() float32 {
	if k.isPorcelain() {
		return dockNarrowH / 2
	}
	return k.R(22)
}

// replyBubble is the agent's bubble: the paper with a hairline, or Porcelain Deck's soft grey
// with none (DESIGN.md · "no border, no tail").
func (k Ink) replyBubble() (ground ui.Color, edge float32) {
	if k.isPorcelain() {
		return ui.Hex(k.porcelain().Bubble), 0
	}
	return k.Paper, 1
}

// replyCorners is the agent's bubble's corners: a tail at the top left, or Porcelain Deck's even 22.
func (k Ink) replyCorners() (float32, float32, float32, float32) {
	if k.isPorcelain() {
		return porcelainBubbleRadius, porcelainBubbleRadius, porcelainBubbleRadius, porcelainBubbleRadius
	}
	return k.R(4), k.R(16), k.R(16), k.R(16)
}

// promptEdge is your bubble's outline: Porcelain Deck's words are a white card with a hairline.
func (k Ink) promptEdge() (width float32, color ui.Color) {
	if k.isPorcelain() {
		return 1, k.Hair2
	}
	return 0, ui.Transparent
}

// replyFace is what an agent's reply is set in: the display face (--fv-serif), except under
// Porcelain Deck, where serif asks and sans answers (porcelain-deck.ts · the bubble's --fv-serif).
func (k Ink) replyFace() string {
	if k.isPorcelain() {
		return facePorcelainText
	}
	return k.face()
}

// porcelainGrain: the canvas is flat porcelain, edge to edge — no grain on the overview.
func (k Ink) porcelainGrain() Ink {
	if k.isPorcelain() {
		k.Grain = ui.Transparent
	}
	return k
}

// porcelainCanvas is porcelain-deck.ts · porcelainCanvas: one flat sheet of the canvas, edge to edge.
func porcelainCanvas(dark bool) skinLayer {
	fill := porcelainLight.Paper
	if dark {
		fill = porcelainDark.Paper
	}
	return skinLayer{
		Image:    skinSVGURL(1, 1, "<rect width='1' height='1' fill='"+fill+"'/>", "none"),
		Size:     "100% 100%",
		Position: "top left",
		Repeat:   "no-repeat",
	}
}

// pickLit is a segmented pick's selected option (agents per row): an ink slab, POI's lit
// block, or — under Porcelain Deck — a porcelain well with ink on it ("Selected: Well fill;
// never a colour tint"; porcelain-deck.ts · .zv-view-cols [aria-pressed]).
func (k Ink) pickLit() (bg, fg ui.Color) {
	switch {
	case k.isPorcelain():
		return k.Paper2, k.Ink
	case k.machineBar():
		bg, fg, _ = k.litBlock()
		return bg, fg
	}
	return k.Ink, k.Paper
}

// pickRadius is a segmented option's corner: 6, or Porcelain Deck's capsule.
func (k Ink) pickRadius() float32 {
	if k.isPorcelain() {
		return 14
	}
	return k.R(6)
}
