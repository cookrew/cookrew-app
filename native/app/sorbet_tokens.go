package app

import (
	_ "embed"

	"github.com/egoist/mygo/ui"
)

// Mobile defaults from DESIGN.md. Named skins retain their own palettes.
// Nunito is the bundled rounded fallback on hosts without SF Pro Rounded.
//
//go:embed fonts/nunito.ttf
var roundedFont []byte

//go:embed fonts/nunito-heavy.ttf
var roundedHeavy []byte

const (
	sorbetHeavy     = "SF Pro Rounded, Nunito Extra, Nunito, Inter"
	sorbetFace      = "SF Pro Rounded, Nunito, Inter"
	sorbetMargin    = 20
	tiltMargin      = 22
	tiltRadius      = 26
	tiltAngle       = -4
	tiltOffset      = 5
	tiltGap         = 26
	sorbetDisplay   = 29
	sorbetTitle     = 16
	sorbetBody      = 16
	sorbetMeta      = 13
	sorbetAgentMeta = 12
	sorbetAgentFace = 38
	sorbetBadge     = 11
	sorbetActionH   = 38
	sorbetActionR   = 13
	sorbetPanelR    = 20
	sorbetBarR      = 23
	sorbetTabH      = 46
	sorbetBarPad    = 7
	sorbetBarH      = sorbetTabH + 2*sorbetBarPad
	sorbetBarGap    = 10
	sorbetBarLift   = sorbetBarH + sorbetBarGap
	// tiltCorner is how far the ghost card's corners peek out (the phone's −4° on a 358 card):
	// a wider card tilts less, so a desk's shows the same sliver and not a wedge.
	tiltCorner = 12.5
)

type sorbetPalette struct {
	peachA, peachB, butterA, butterB, lilacA, lilacB, pinkA, pinkB, mintA, mintB ui.Color
	black, white, shadow                                                         ui.Color
}

// sorbetLook turns the flat look on, at every width on the default skin; the renderer-parity
// tests turn it off, since the React renderer they compare against still draws the earlier look.
var sorbetLook = true

func mobileInk(k Ink, width float32) Ink {
	if !sorbetLook || k.Skin != "ink" {
		return k
	}
	tint := func(light, dark string) ui.Color {
		if k.Dark {
			return ParseColor(dark)
		}
		return ParseColor(light)
	}
	t := &sorbetPalette{
		peachA: tint("#F7B48C", "#C98459"), peachB: tint("#F2A070", "#B26A41"),
		butterA: tint("#FFEDB0", "#C9A64F"), butterB: tint("#FFD27C", "#B0862F"),
		lilacA: tint("#E6D3FC", "#A38AD6"), lilacB: tint("#D2B3F6", "#7557AE"),
		pinkA: tint("#FBC4DA", "#C27A99"), pinkB: tint("#F7A6C6", "#A85D80"),
		mintA: tint("#CDEBD8", "#6FA98A"), mintB: tint("#A9DBC0", "#4F8A6C"),
		black: ParseColor("#1B1B1D"), white: ParseColor("#FFFFFF"), shadow: ParseColor("#6B4A2A").Alpha(.14),
	}
	k.sorbet, k.Face = t, sorbetFace
	k.Paper, k.Card = tint("#FDF4E7", "#1A1613"), tint("#FFFDF9", "#26211C")
	k.Paper2 = tint("#F5E9D8", "#312A24")
	k.Paper3 = k.Paper2
	k.Hair = tint("#EADFCF", "#3D352D")
	k.Hair2, k.Rule = k.Hair, k.Hair
	k.Ink, k.InkSoft = tint("#1B1B1D", "#FBF3E8"), tint("#2E2B28", "#EBE2D6")
	k.Muted, k.Dim = tint("#756D64", "#A99E91"), tint("#A69C90", "#91877A")
	// A filled thing is the scheme's ink, lettered in the other end: black under white by day,
	// cream under black at night. Black at night was the ground's own color (owner 12-22).
	fill, onFill := t.black, t.white
	if k.Dark {
		fill, onFill = k.Ink, t.black
	}
	k.Gold, k.OnGold, k.GoldSoft = fill, onFill, k.Paper2
	k.Seal, k.SealFill, k.SealText, k.OnSeal = k.Ink, fill, k.Ink, onFill
	k.Wait, k.Watch, k.Moss = k.Ink, k.InkSoft, k.InkSoft
	k.WaitFill, k.OnWait, k.BadgeFill, k.OnBadge = fill, onFill, fill, onFill
	k.Note, k.NoteText = t.butterA, t.black
	k.Violet, k.VioletSoft = tint("#8B63D9", "#B79BF0"), tint("#E6D3FC", "#7557AE")
	k.Shadow, k.ShadowSm = t.shadow, t.shadow
	k.Grain, k.Wash = ui.Transparent, ui.Transparent
	return k
}

func (k Ink) metaFace() string {
	if k.sorbet != nil {
		return k.Face
	}
	return Mono
}
