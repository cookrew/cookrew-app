package app

// skin-look.ts · paletteOf, skinSwatch and sumiTokens. The views read the
// tokens from tokens.json (parity/oracle/skins.mjs); these are the same
// arithmetic, so the oracle can check the port value by value and the sheet
// can draw each skin's swatch.

func isDrawnSkin(id string) bool {
	_, ok := skinLooks[id]
	return ok
}

// skinPaletteOf is the palette a skin draws with: its dark one at night, else whichever it has.
func skinPaletteOf(id string, night bool) skinPal {
	look := skinLooks[id]
	p := look.Light
	if night {
		p = look.Dark
		if p == nil {
			p = look.Light
		}
	} else if p == nil {
		p = look.Dark
	}
	return *p
}

// skinSwatch is what the picker shows of a skin: its ground, a card, its ink and its theme colour, in its face.
type skinSwatch struct {
	Paper, Card, Ink, Muted, Accent, OnAccent, Display string
}

func skinSwatchOf(id string, night bool) skinSwatch {
	// Ink and root draw from their own sheets (ink-theme.css, root-theme.css); these are their values.
	if !isDrawnSkin(id) && id != "root" {
		id = "ink" // the renderer only ever asks for a skin; anything else is the default
	}
	if id == "ink" {
		if night {
			return skinSwatch{Paper: "#15130f", Card: "#211e18", Ink: "#ece4d2", Muted: "#9a917f", Accent: "#d6a24e", OnAccent: "#15130f", Display: "'Iowan Old Style', Palatino, Literata, Georgia, serif"}
		}
		return skinSwatch{Paper: "#f4efe4", Card: "#fbf8f1", Ink: "#1d1a16", Muted: "#6f675b", Accent: "#e2b866", OnAccent: "#1d1a16", Display: "'Iowan Old Style', Palatino, Literata, Georgia, serif"}
	}
	if id == "root" {
		return skinSwatch{Paper: "#050706", Card: "#0e1210", Ink: "#dce1db", Muted: "#8a948b", Accent: "#ff3b3b", OnAccent: "#050706", Display: "'Helvetica Neue', Helvetica, Arial, Inter, sans-serif"}
	}
	p := skinPaletteOf(id, night)
	accent := skinOf(id).Accent
	return skinSwatch{Paper: p.Paper, Card: p.Card, Ink: p.Ink, Muted: p.Mute, Accent: accent, OnAccent: skinOnFill(accent, p), Display: skinLooks[id].Display}
}

// skinToken is one declaration, in the order sumiTokens writes them.
type skinToken struct{ Name, Value string }

// skinTextureOf is the texture a skin lays on the ground, by day or at night
// (none for ink and root: their sheets keep only the grain).
func skinTextureOf(id string, night bool) []skinLayer {
	look, ok := skinLooks[id]
	if !ok {
		return nil
	}
	return look.Texture(skinPaletteOf(id, night))
}
