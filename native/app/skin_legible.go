package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// Words that name their own color keep it off the ground's: a hue picked for paper is too
// deep to read at night, and a pastel stays light in both schemes.

// legible is a hue drawn for paper (a refusal's red, a done's green) as this scheme can read
// it: itself by day, lifted half way to white on a dark ground.
func (k Ink) legible(hue ui.Color) ui.Color {
	if k.Dark {
		return hue.Mix(ui.RGB(255, 255, 255), 0.5)
	}
	return hue
}

// tinted is a pale ground picked for paper as this scheme draws it: itself by day, and at
// night a wash of the hue in the card, so the scheme's light ink still reads on it.
func (k Ink) tinted(pale, hue ui.Color) ui.Color {
	if k.Dark {
		return k.Card.Mix(hue, 0.16)
	}
	return pale
}

// onPastel is k for what is written on a Sorbet pastel (a prompt's bubble, a waiting word's).
// The pastels are light enough for black in both schemes and never for the night's cream.
func (k Ink) onPastel() Ink {
	if k.sorbet == nil || !k.Dark {
		return k
	}
	black := k.sorbet.black
	k.Ink, k.InkSoft, k.SealText, k.Muted = black, black, black, black.Alpha(0.85)
	return k
}

// inkOn is what a control's words are written in: on its gold fill when it is lit (or the
// primary one), else the skin's ink on its card.
func (k Ink) inkOn(gold bool) ui.Color {
	if gold {
		return k.primaryInk()
	}
	return k.Ink
}

// sheetEdge is the hard edge a sheet throws (its shadow): the accent, but black in the default look,
// whose accent is cream at night (a sheet lit from behind).
func (k Ink) sheetEdge() ui.Color {
	if k.sorbet != nil {
		return k.sorbet.black
	}
	return k.Gold
}

// onHue is what is written on an agent's own color: the card's paper by day, and at night
// black or white, whichever the hue is further from.
func (k Ink) onHue(hue ui.Color) ui.Color {
	if !k.Dark {
		return k.Card
	}
	// 0.179 is the luminance black and white stand equally far from (WCAG).
	if hueLuminance(hue) > 0.179 {
		return ui.RGB(0, 0, 0)
	}
	return ui.RGB(255, 255, 255)
}

// hueLuminance is a color's WCAG relative luminance.
func hueLuminance(c ui.Color) float64 {
	lin := func(v uint8) float64 {
		s := float64(v) / 255
		if s <= 0.04045 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	return 0.2126*lin(c.R) + 0.7152*lin(c.G) + 0.0722*lin(c.B)
}
