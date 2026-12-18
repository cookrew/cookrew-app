package app

import (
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

func sorbetActive(c *ui.Context, k Ink, width float32, count int, hitl []FleetAgent) {
	t := k.sorbet
	detail := strings.ToLower(chatHitlWords(hitl))
	if strings.HasPrefix(detail, "1 need you") {
		detail = strings.Replace(detail, "1 need you", "1 needs you", 1)
	}
	if detail == "" {
		detail = "All caught up"
	}
	sorbetCard(c, k, width, "", nil, func(art float32) {
		ui.Column(c).Grow(1).Shrink(1).Gap(3).Children(func() {
			ui.Row(c).AlignItems(ui.Center).Gap(9).Children(func() {
				ui.Text(c, "Active").Font(sorbetHeavy).FontSize(sorbetDisplay).FontWeight(800).LetterSpacing(-.4).LineHeight(1.15).TextColor(t.black)
				sorbetCount(c, k, count, false)
			})
			ui.Text(c, detail).Font(k.Face).FontSize(sorbetMeta).FontWeight(700).TextColor(t.black).Wrap()
		})
		if art > 55 {
			ui.Image(c, sorbetArt).Size(art, art*108/154).IgnoreInput(true)
		}
	})
}

// sorbetCard is the tilted peach card over the feed; body lays out its row, given the art's
// width. With press, the whole card is one button named label.
func sorbetCard(c *ui.Context, k Ink, width float32, label string, press func(), body func(art float32)) {
	t := k.sorbet
	w := width - 2*tiltMargin
	const h = 108
	art := min(float32(146), max(0, w-190))
	if press != nil {
		art = min(float32(112), max(0, w-230)) // the face and the name take the room
	}
	ui.Box(c).Size(w, h).AlignSelf(ui.Center).Margin(tiltGap, 0).Shrink(0).Children(func() {
		ui.Box(c).Absolute().Size(w, h).Top(tiltOffset).Radius(k.R(tiltRadius)).Background(t.lilacA).Rotate(tiltAngle).IgnoreInput(true)
		face := ui.Row(c.Key("sorbet-hero")).Absolute().ZIndex(1).Size(w, h).AlignItems(ui.Center).Padding(0, 10, 0, sorbetMargin).
			Radius(k.R(tiltRadius)).Gradient(t.peachA, t.peachB, 180)
		if press != nil {
			face = tapFeel(face.Gap(12).Label(label).Tooltip(label).OnClick(press), t.black, tiltRadius)
		}
		face.Children(func() { body(art) })
	})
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

// The expanded capsule shares the original keys, hit targets and file drops.
// Use the compact controls when the keyboard or a full agent needs the space.
func (s *Store) sorbetBar(k Ink) bool {
	return k.sorbet != nil && s.oneBarOn() && s.full == "" && !s.pr.trayUp && !s.pr.who
}

func (s *Store) sorbetTab(c *ui.Context, k Ink, which string, pic func(ui.Color), n int, hot bool, label string, press func()) ui.Element {
	lit := s.p6.pending == which
	fg, bg := k.Ink, ui.Transparent
	if lit {
		fg, bg = k.sorbet.white, k.sorbet.black
	}
	name := "Artifacts"
	if which == "agents" {
		name = "Agents"
	}
	el := ui.Row(c.Key("dock-" + which)).Grow(1).Width(0).Height(sorbetTabH).Radius(k.R(sorbetBarR)).Background(bg).
		Gap(7).AlignItems(ui.Center).Justify(ui.Center).Label(label).Tooltip(label).OnClick(press)
	el.Children(func() {
		pic(fg)
		ui.Text(c, name).Font(sorbetHeavy).FontSize(14).FontWeight(800).TextColor(fg).SingleLine().Shrink(1).IgnoreInput(true)
		if n > 0 {
			sorbetCount(c, k, n, lit)
		}
		if hot {
			ui.Box(c).Size(6, 6).Radius(k.R(3)).Background(k.sorbet.peachB).IgnoreInput(true)
		}
	})
	return tapFeel(el, k.Ink, sorbetBarR)
}
