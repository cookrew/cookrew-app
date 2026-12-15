package app

import (
	"math"
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// PIXEL BLOOM (shared/pixel-bloom.ts, design/pixel-bloom.md): a pink-to-mint
// pixel-dither wallpaper with black lowercase names on it, and one dark slate
// card per screen. The palette the app wears is the wallpaper's; the agent's
// sheet is the slate card (Slate). Every value is the shared file's; the
// oracle (skin_look_oracle_test.go) holds the palettes and the wallpaper's SVG
// to the renderer's, value for value.

const (
	bloomPink    = "#FFA8D8"
	bloomMint    = "#9FF3E6"
	bloomPrimary = "#0E1114"
	// BLOOM_DITHER: the wallpaper's grid and its seed.
	bloomCols, bloomRows, bloomSeed = 64, 40, 0x5eed
	// BLOOM_RADIUS.card: the slate card's corner.
	bloomCardRadius = 36
	faceBloom       = "ui-rounded, 'SF Pro Rounded', 'Arial Rounded MT Bold', Nunito, Inter, 'PingFang SC', sans-serif"
	faceBloomText   = "-apple-system, 'SF Pro Text', Inter, 'PingFang SC', system-ui, sans-serif"
)

// BLOOM_GROUND: the wallpaper's palette, by day and at night.
var (
	bloomGroundLight = skinPal{Dark: false, Paper: bloomPink, Paper2: "#FFFFFF", Card: "#FFFFFF", Sheet: "#1E2A33",
		Ink: bloomPrimary, Ink2: "#3D4650", Mute: "#3D4650", Faint: "#6E7C87",
		Signal: "#B8216E", Good: "#137A6C", Warn: bloomPink, Blue: "#3D4650", AI: "#7A5AD6", Media: "#D6408F", Dev: "#137A6C"}
	bloomGroundDark = skinPal{Dark: true, Paper: "#7C3160", Paper2: "#1E2A33", Card: "#1E2A33", Sheet: "#141C22",
		Ink: "#F6F7F8", Ink2: "#C3CBD1", Mute: "#C3CBD1", Faint: "#6E7C87",
		Signal: "#FFD1EA", Good: "#C8FFF6", Warn: bloomPink, Blue: "#C3CBD1", AI: "#D9CCFF", Media: bloomPink, Dev: bloomMint}
	// BLOOM_CARD: the slate card's palette (its paper is the standard bubble, flattened).
	bloomCardLight = skinPal{Dark: true, Paper: "#3E484F", Paper2: "#26343F", Card: "#1E2A33", Sheet: "#26343F",
		Ink: "#F2F5F7", Ink2: "#A7B3BC", Mute: "#A7B3BC", Faint: "#6E7C87",
		Signal: bloomPink, Good: bloomMint, Warn: bloomPink, Blue: bloomMint, AI: "#C9B8FF", Media: bloomPink, Dev: bloomMint}
	bloomCardDark = skinPal{Dark: true, Paper: "#30373D", Paper2: "#1C262E", Card: "#141C22", Sheet: "#1C262E",
		Ink: "#F2F5F7", Ink2: "#A7B3BC", Mute: "#A7B3BC", Faint: "#6E7C87",
		Signal: bloomPink, Good: bloomMint, Warn: bloomPink, Blue: bloomMint, AI: "#C9B8FF", Media: bloomPink, Dev: bloomMint}
)

func init() {
	// In the picker's order: after Riso, before Root (shared/skins.ts · SKINS).
	at := len(skinCatalog) - 1
	entry := skinInfo{ID: "bloom", Name: "Pixel Bloom", Zh: "像素花", Note: "A pink-to-mint pixel wallpaper, one slate card and black capsules", Mode: "both", Accent: bloomPink}
	skinCatalog = append(skinCatalog[:at:at], entry, skinCatalog[at])
	skinLooks["bloom"] = skinLook{
		Light:   &bloomGroundLight,
		Dark:    &bloomGroundDark,
		Display: faceBloom,
		Body:    faceBloomText,
		Texture: func(p skinPal) []skinLayer { return []skinLayer{bloomWallpaper(p.Dark)} },
	}
}

// bloomScatter is the wallpaper's seeded scatter (skinHash from the seed on).
func bloomScatter(i int) float64 { return skinHash(i + bloomSeed) }

// bloomCellIsMint is pixel-bloom.ts · bloomCellIsMint: the top half pink, the bottom mint, and
// only the checkerboard's cells trading, likelier toward the middle.
func bloomCellIsMint(x, y int) bool {
	t := 0.0
	if bloomRows > 1 {
		t = float64(y) / float64(bloomRows-1)
	}
	base := t >= 0.5
	if (x+y)%2 != 0 {
		return base
	}
	reach := math.Min(1, math.Max(0, 1-math.Abs(t-0.5)/0.42))
	chance := math.Min(1, math.Max(0, math.Pow(reach, 1.3)+(bloomScatter(y*bloomCols+x)-0.5)*0.35))
	if bloomScatter(y*bloomCols+x+7919) < chance {
		return !base
	}
	return base
}

// bloomDitherSvg is pixel-bloom.ts · bloomDitherSvg: the two halves, then each colour's traded cells.
func bloomDitherSvg(top, bottom string) string {
	half := bloomRows / 2
	var toMint, toPink strings.Builder
	cell := func(b *strings.Builder, x, y int) {
		b.WriteString("M" + strconv.Itoa(x) + " " + strconv.Itoa(y) + "h1v1h-1z")
	}
	for y := 0; y < bloomRows; y++ {
		for x := 0; x < bloomCols; x++ {
			mint := bloomCellIsMint(x, y)
			if y < half && mint {
				cell(&toMint, x, y)
			}
			if y >= half && !mint {
				cell(&toPink, x, y)
			}
		}
	}
	return "<g shape-rendering='crispEdges'>" +
		"<rect width='" + strconv.Itoa(bloomCols) + "' height='" + strconv.Itoa(half) + "' fill='" + top + "'/>" +
		"<rect y='" + strconv.Itoa(half) + "' width='" + strconv.Itoa(bloomCols) + "' height='" + strconv.Itoa(bloomRows-half) + "' fill='" + bottom + "'/>" +
		"<path d='" + toMint.String() + "' fill='" + bottom + "'/>" +
		"<path d='" + toPink.String() + "' fill='" + top + "'/>" +
		"</g>"
}

// bloomWallpaper is pixel-bloom.ts · bloomTexture: the dither over the whole ground, square cells (slice).
func bloomWallpaper(dark bool) skinLayer {
	top, bottom := bloomPink, bloomMint
	if dark {
		top, bottom = "#7C3160", "#1B554F"
	}
	return skinLayer{
		Image:    skinSVGURL(bloomCols, bloomRows, bloomDitherSvg(top, bottom), "xMidYMid slice"),
		Size:     "100% 100%",
		Position: "top left",
		Repeat:   "no-repeat",
	}
}

// isBloom is whether this ink is Pixel Bloom's.
func (k Ink) isBloom() bool { return k.Skin == "bloom" }

// bloomFills is Pixel Bloom's one fix on the palette's arithmetic: a pink fill carries Ink words
// by night too (the palette's own pick there is its dark paper, pink on pink).
func (k Ink) bloomFills() Ink {
	if !k.isBloom() {
		return k
	}
	k.OnGold = ui.Hex(bloomPrimary)
	return k
}

// Slate is the ink inside the one slate card (pixel-bloom.ts · the front scope): light words,
// grey bubbles, the raised slate for fields. Elsewhere it is the theme itself.
func (k Ink) Slate() Ink {
	if !k.isBloom() {
		return k
	}
	p := bloomCardLight
	if k.Dark {
		p = bloomCardDark
	}
	t := map[string]string{}
	for _, tok := range skinSumiTokens(p, bloomPink) {
		if name, ok := strings.CutPrefix(tok.Name, "--sumi-"); ok {
			t[name] = tok.Value
		}
	}
	slate := inkFromTokens(t, true, k.Skin)
	slate.Clear, slate.Solid, slate.Face, slate.VI = k.Clear, k.Solid, k.Face, k.VI
	slate.OnGold = ui.Hex(bloomPrimary)
	slate.Hair = ParseColor("rgba(255, 255, 255, 0.1)")
	return slate
}

// sheetRadius is an agent sheet's corner: the slate card's 36 under Pixel Bloom, else 16.
func (k Ink) sheetRadius() float32 {
	if k.isBloom() {
		return bloomCardRadius
	}
	if k.isPorcelain() {
		return porcelainCardRadius
	}
	return k.R(16)
}

// promptBubble is your words' bubble: the gold's soft wash, or Pixel Bloom's strong slate.
func (k Ink) promptBubble() ui.Color {
	if k.isBloom() {
		if k.Dark && k.Card == ParseColor(bloomCardDark.Card) {
			return ui.Hex("#2D3943")
		}
		return ui.Hex("#3A4752")
	}
	if k.isPorcelain() {
		// Porcelain Deck: your words are a white card (its hairline is promptEdge).
		return k.Card
	}
	return k.GoldSoft
}

// bubbleCorners is your bubble's corners: a tail at the bottom right, or Pixel Bloom's even 22.
func (k Ink) bubbleCorners() (float32, float32, float32, float32) {
	if k.isBloom() || k.isPorcelain() {
		return 22, 22, 22, 22
	}
	return k.R(16), k.R(16), k.R(4), k.R(16)
}
