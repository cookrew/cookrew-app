package app

import (
	"github.com/egoist/mygo/ui"
)

// The sheets' foot buttons (the template grid went with the templates, owner 12-09).

// p7SheetFootButton is NewSheet's .cr-ws-cancel / .cr-ws-create in the ink:
// 36 high, 9px caps; cancel on the hairline, create gold on the rule.
func p7SheetFootButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, fg, edge := ui.Color{}, k.Muted, k.Hair2
	if primary {
		bg, fg, edge = k.Gold, k.OnGold, k.Rule
		if disabled { // workspace-wall.css · .cr-ws-create:disabled { filter: saturate(0.4) }
			bg, fg, edge = p7Saturate(bg, .4), p7Saturate(fg, .4), p7Saturate(edge, .4)
		}
	}
	b := tapFeel(ui.Box(c).Height(36).Padding(0, 11).Radius(k.R(3)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).Justify(ui.Center).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click), k.Ink, k.R(3)).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).LetterSpacing(.72).TextColor(fg).SingleLine()
	})
	if disabled && primary {
		b.Opacity(.55)
	}
	return b
}

// p7Saturate is CSS saturate(s) on one colour (Filter Effects' feColorMatrix saturate).
func p7Saturate(col ui.Color, s float64) ui.Color {
	r, g, b := float64(col.R), float64(col.G), float64(col.B)
	ch := func(v float64) uint8 { return uint8(max(0, min(255, v+.5))) }
	return ui.Color{
		R: ch((.213+.787*s)*r + (.715-.715*s)*g + (.072-.072*s)*b),
		G: ch((.213-.213*s)*r + (.715+.285*s)*g + (.072-.072*s)*b),
		B: ch((.213-.213*s)*r + (.715-.715*s)*g + (.072+.928*s)*b),
		A: col.A,
	}
}
