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

// skinSumiTokens is every --sumi-* the ink theme defines, from one palette and its accent.
func skinSumiTokens(p skinPal, accent string) []skinToken {
	seal := skinLegible(accent, p.Paper, 3)
	sealText := skinLegible(accent, p.Paper, 4.5)
	if accent == poiAccent && !p.Dark {
		seal = sealText // small workspace counts need the higher contrast
	}
	shadow := "#000000"
	if !p.Dark {
		shadow = skinMix(p.Ink, "#000000", 0.4)
	}
	d := p.Dark
	lift := "0 1px 2px " + skinAlpha(shadow, 0.06) + ", 0 10px 28px " + skinAlpha(shadow, 0.1)
	if d {
		lift = "0 0 0 1px " + skinAlpha(p.Ink, 0.08) + ", 0 12px 32px rgba(0, 0, 0, 0.6)"
	}
	return []skinToken{
		{"color-scheme", skinPick(d, "dark", "light")},
		{"--sumi-paper", p.Paper},
		{"--sumi-paper-2", p.Paper2},
		{"--sumi-paper-3", skinMix(p.Paper2, p.Ink, skinPickN(d, 0.07, 0.05))},
		{"--sumi-card", p.Card},
		{"--sumi-ink", p.Ink},
		{"--sumi-ink-soft", skinLegible(p.Ink2, p.Paper, 6)},
		{"--sumi-muted", skinLegible(p.Mute, p.Card, 4.5)},
		{"--sumi-dim", p.Faint},
		{"--sumi-hair", skinAlpha(p.Ink, 0.1)},
		{"--sumi-hair-2", skinAlpha(p.Ink, 0.16)},
		{"--sumi-rule", skinAlpha(p.Ink, skinPickN(d, 0.36, 0.42))},
		{"--sumi-seal", seal},
		{"--sumi-seal-fill", seal},
		{"--sumi-seal-text", sealText},
		{"--sumi-on-seal", skinOnFill(seal, p)},
		{"--sumi-gold", accent},
		{"--sumi-gold-soft", skinMix(p.Paper, accent, skinPickN(d, 0.2, 0.18))},
		{"--sumi-on-gold", skinOnFill(accent, p)},
		{"--sumi-wait", skinLegible(p.Signal, p.Paper, 4.5)},
		{"--sumi-watch", skinLegible(skinMix(p.Good, p.AI, 0.5), p.Paper, 4.6)},
		{"--sumi-moss", p.Good},
		{"--sumi-violet", p.AI},
		{"--sumi-violet-soft", skinMix(p.Paper, p.AI, 0.22)},
		{"--sumi-note", skinMix(p.Card, p.Warn, skinPickN(d, 0.18, 0.24))},
		{"--sumi-note-text", p.Ink},
		{"--sumi-wash", skinAlpha(accent, skinPickN(d, 0.1, 0.14))},
		{"--sumi-grain", skinAlpha(p.Ink, skinPickN(d, 0.035, 0.05))},
		{"--sumi-scrim", skinAlpha(skinPick(d, "#000000", p.Ink), skinPickN(d, 0.62, 0.4))},
		{"--sumi-shadow", skinAlpha(shadow, skinPickN(d, 0.5, 0.1))},
		{"--sumi-shadow-sm", skinAlpha(shadow, skinPickN(d, 0.4, 0.08))},
		{"--sumi-lift", lift},
		{"--phos", sealText},
		{"--phos-dim", p.Mute},
		{"--phos-glow", accent},
		{"--phos-bg", p.Paper},
		{"--zv-fold-a", skinPick(d, "1.3", "1")},
		{"background", p.Paper},
	}
}

// skinTextureOf is the texture a skin lays on the ground, by day or at night
// (none for ink and root: their sheets keep only the grain).
func skinTextureOf(id string, night bool) []skinLayer {
	look, ok := skinLooks[id]
	if !ok {
		return nil
	}
	return look.Texture(skinPaletteOf(id, night))
}
