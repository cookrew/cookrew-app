package app

import (
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// A crescent trail, two glints and the open capsule. The art stays upright
// with the card and clear of the live counters.
var sorbetArt = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 154 108">
<path d="M5 78C-3 54 111 16 144 32C175 49 46 105 13 86" stroke="#FFF2C8" stroke-width="2.5" fill="none" stroke-linecap="round"/>
<path d="M61 40H96V96H61A28 28 0 0 1 61 40" fill="#7568F2"/>
<path d="M57 58V65M71 58V65M57 75Q64 84 71 75" stroke-width="5" stroke="#FFFDF9" stroke-linecap="round" fill="none"/>
<path d="M74 26L103 12C138 -3 161 49 126 64L96 77Z" fill="#FF825F"/>
<path d="M107 21Q112 36 126 34Q112 40 114 54Q107 40 94 41Q108 35 107 21" fill="#FFFDF9"/>
<path d="M12 14Q14 24 22 24Q14 26 12 34Q10 26 2 24Q10 23 12 14M125 78Q127 89 136 89Q127 91 125 100Q123 91 114 89Q123 87 125 78" fill="#1B1B1D"/>
<circle cx="49" cy="15" r="4" fill="#FFFDF9"/><circle cx="147" cy="71" r="3" fill="#FFFDF9"/>
</svg>`))

func sorbetActive(c *ui.Context, k Ink, width float32, compact bool, count int, hitl []FleetAgent, elsewhere int) {
	t := k.sorbet
	detail := strings.ToLower(chatHitlWords(hitl))
	if strings.HasPrefix(detail, "1 need you") {
		detail = strings.Replace(detail, "1 need you", "1 needs you", 1)
	}
	switch {
	case elsewhere > 0 && detail != "":
		detail += " · " + elsewhereWords(elsewhere)
	case elsewhere == 1:
		detail = "1 elsewhere wants you"
	case elsewhere > 1:
		detail = elsewhereWords(elsewhere) + " want you"
	}
	if detail == "" {
		detail = "All caught up"
	}
	titleSize := float32(sorbetDisplay)
	if compact {
		titleSize = 20
	}
	sorbetCard(c, k, width, compact, "", nil, func(art float32) {
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(3).Children(func() {
			ui.Row(c).AlignItems(ui.Center).Gap(9).Children(func() {
				ui.Text(c, "Active").Font(sorbetHeavy).FontSize(titleSize).FontWeight(800).LetterSpacing(-.4).LineHeight(1.15).TextColor(t.black)
				sorbetCount(c, k, count, false)
			})
			summary := ui.Text(c, detail).Font(k.Face).FontSize(sorbetMeta).FontWeight(700).TextColor(t.black)
			if compact {
				summary.SingleLine().Shrink(1)
			} else {
				summary.Wrap()
			}
		})
		if art > 55 {
			ui.Image(c, sorbetArt).Size(art, art*108/154).IgnoreInput(true)
		}
	})
}

// sorbetCard is the tilted peach card over the feed; body lays out its row, given the art's
// width. With press, the whole card is one button named label.
func sorbetCard(c *ui.Context, k Ink, width float32, compact bool, label string, press func(), body func(art float32)) (card ui.Element) {
	t := k.sorbet
	w := max(1, width-2*tiltMargin)
	h, gap, radius := float32(108), float32(tiltGap), float32(tiltRadius)
	art := min(float32(146), max(0, w-190))
	if press != nil {
		art = min(float32(112), max(0, w-230)) // the face and the name take the room
	}
	if compact {
		h, gap, radius, art = 62, 6, sorbetPanelR, 0
	}
	ui.Box(c).Size(w, h).AlignSelf(ui.Center).Margin(gap, 0).Shrink(0).Children(func() {
		if !compact {
			ui.Box(c).Absolute().Size(w, h).Top(tiltOffset).Radius(k.R(radius)).Background(t.lilacA).Rotate(sorbetTilt(w)).IgnoreInput(true)
		}
		face := ui.Row(c.Key("sorbet-hero")).Absolute().ZIndex(1).Size(w, h).AlignItems(ui.Center).Padding(0, 10, 0, sorbetMargin).
			Radius(k.R(radius)).Gradient(t.peachA, t.peachB, 180)
		if press != nil {
			face = tapFeel(face.Gap(12).Label(label).Tooltip(label).OnClick(press), t.black, radius)
		}
		face.Children(func() { body(art) })
		card = face
	})
	return card
}

func sorbetCount(c *ui.Context, k Ink, n int, inverted bool) {
	bg, fg := k.sorbet.black, k.sorbet.white
	if inverted {
		bg, fg = fg, bg
	}
	text := itoa(n)
	if n > 99 {
		text = "99+"
	}
	ui.Row(c).MinWidth(20).Height(20).Padding(0, 6).Radius(k.R(10)).AlignItems(ui.Center).Justify(ui.Center).Background(bg).IgnoreInput(true).Children(func() {
		ui.Text(c, text).Font(k.Face).FontWeight(800).FontSize(sorbetBadge).TextColor(fg).NoWrap()
	})
}

// sorbetTilt is the ghost card's angle for a card w wide: Sorbet's −4° on a phone, less on a
// wider card, so its corners peek out by the same tiltCorner points.
func sorbetTilt(w float32) float32 {
	if w <= 0 {
		return tiltAngle
	}
	deg := float32(math.Asin(math.Min(1, float64(tiltCorner/(w/2))))) * 180 / math.Pi
	return -min(-tiltAngle, deg)
}
