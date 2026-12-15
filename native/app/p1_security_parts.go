package app

import (
	"github.com/egoist/mygo/ui"
)

// p1Select is .cr-acct-select: a pixel select — 2px line, cream, mono 8.5
// at 0.06em, 4/6 in, the browser's own small chevron at its right — whose
// popup lists the options in the same face.
func p1Select(c *ui.Context, k Ink, key, label string, selected *string, options []string, changed func()) {
	sel := ui.SelectBase(c.Key(key), selected)
	sel.Trigger.Height(26).Padding(0, 6, 0, 8).Gap(6).AlignItems(ui.Center).Background(k.Card).Border(2, k.Rule).
		Label(label).Children(func() {
		ui.Text(c, *selected).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).TextColor(k.Ink).NoWrap()
		p1Chevron(c, k)
	})
	if sel.Trigger.Changed() && changed != nil {
		changed()
	}
	sel.Popup(func(panel ui.Element) {
		panel.Padding(2).Background(k.Card).Border(1, k.Rule)
		for _, option := range options {
			item := sel.Item(option).Padding(4, 8)
			if item.Highlighted() {
				item.Background(k.GoldSoft)
			}
			item.Children(func() {
				ui.Text(c, option).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).TextColor(k.Ink).NoWrap()
			})
		}
	})
}

// p1Chevron is the closed select's mark: a heavy little V, 8 wide.
func p1Chevron(c *ui.Context, k Ink) {
	ui.Box(c).Size(9, 6).Children(func() {
		ui.Box(c).Absolute().Left(0).Top(2).Size(6, 2).Background(k.Ink).Rotate(40)
		ui.Box(c).Absolute().Left(3).Top(2).Size(6, 2).Background(k.Ink).Rotate(-40)
	})
}
