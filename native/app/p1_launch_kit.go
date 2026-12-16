package app

import (
	"github.com/egoist/mygo/ui"
)

// launch-settings.css in the ink theme (P1, measured against the renderer):
//
//	.ls-group   a 1.5px soft line round rows on the sheet's paper
//	.ls-row     a grid: the label and its control, then the wide lines; 8/12 in,
//	            a soft line between rows
//	.ls-toggle  34×20 square switch: a 1.5px line, a 13px knob 2 or 16 in
//	.ls-seg     radio buttons joined by 1.5px lines, the chosen one in ink (p1LsSegLabelled)
//	.ls-more    "Details" under a dotted underline, the text 1.45 in ink-soft

// p1LsGroup draws rows inside .ls-group, with the line between them.
func p1LsGroup(c *ui.Context, k Ink, w float32, rows ...func(inner float32)) {
	// 1.5px in the CSS; Chrome lands it on one device pixel at ×1, MyGo on two.
	ui.Column(c).Width(w).Border(1, k.Hair2).Background(k.Paper).Children(func() {
		inner := w - 2
		first := true
		for _, row := range rows {
			if row == nil {
				continue
			}
			if !first {
				ui.Box(c).Width(inner).Height(1).Background(k.Hair2)
			}
			first = false
			row(inner)
		}
	})
}

// p1LsRow is one .ls-row: the label (600 13/1.3) and its control on one line,
// then the wide lines under it, 2 apart.
func p1LsRow(c *ui.Context, k Ink, w float32, label string, control func(), wide func(inner float32)) {
	inner := w - 24
	ui.Column(c).Width(w).Padding(8, 12).Gap(2).Children(func() {
		ui.Row(c).Width(inner).Gap(14).AlignItems(ui.Center).Children(func() {
			ui.Text(c, label).Font(Sans).FontSize(13).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).Grow(1).Wrap()
			if control != nil {
				control()
			}
		})
		if wide != nil {
			wide(inner)
		}
	})
}

// p1LsHint is .ls-sheet .ls-row .gs-hint: 11.5/1.4 in muted.
func p1LsHint(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(Sans).FontSize(11.5).LineHeight(1.4).TextColor(k.Muted).Wrap().Width(w)
}

// p1LsToggle is .ls-toggle: square, a 13px knob that sits left off, right on.
func p1LsToggle(c *ui.Context, k Ink, on bool) {
	track, knob, x := k.Paper3, k.Rule, float32(.5)
	if on {
		track, knob, x = k.Gold, k.Card, 14.5
	}
	ui.Box(c).Size(34, 20).Background(track).Border(1.5, k.Rule).Children(func() {
		ui.Box(c).Absolute().Left(x).Top(2).Size(13, 13).Background(knob)
	})
}

// p1LsMore is .ls-more: "Details" under a dotted line; open, the text under it.
func p1LsMore(c *ui.Context, k Ink, label string, open bool, text string, w float32, toggle func()) {
	ui.Column(c).Width(w).Children(func() {
		tapFeel(ui.Box(c).Height(14).Label(label).OnClick(toggle), k.Ink, 0).Children(func() {
			ui.Text(c, "Details").Font(Sans).FontSize(11).TextColor(k.Muted)
			// text-decoration: underline dotted, 2 under: a pixel on, a pixel off.
			ui.Row(c).Absolute().Left(0).Top(13).Height(1).Gap(1).Children(func() {
				for i := 0; i < 18; i++ {
					ui.Box(c).Size(1, 1).Background(k.Muted)
				}
			})
		})
		if open {
			ui.Box(c).Margin(4, 0, 0, 0).Children(func() {
				ui.Text(c, text).Font(Sans).FontSize(11.5).LineHeight(1.45).TextColor(k.InkSoft).Wrap().Width(w)
			})
		}
	})
}
