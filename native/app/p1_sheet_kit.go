package app

import (
	"github.com/egoist/mygo/ui"
)

// The account sheets as the ink theme draws them (P1, measured against the
// renderer): grant-surface.css's gs-* primitives under zoom/ink-theme.css and
// team-fork.css's `.cr-sheet` re-dressing.
//
//	.gs-scrim.cr-sheet   rgba(29,26,22,.4) over the window, 20px in
//	.gs-sheet.cr-sheet   paper card: 1px hair-2, radius 12, the soft lift, 22/24 in, ≤ 90vh
//	.gs-sheet-head h2    serif 18/600
//	.gs-primary          pixel caps on amber, 2px line, 2/2 hard shadow, 6/10
//	.gs-ghost            pixel caps on cream, 2px line, 6/10 (the footer's)
//	.gs-revoke           bare pixel caps in rose, bold, 3/6 + 1.5 clear border (a row's act)
//	row ghost            the bare act in ink-soft (.cr-acct-device .gs-ghost, …)

// p1SheetFrame is the scrim and a centred .gs-sheet of width (560 by default,
// .gs-small 420). head draws the head row's left; a ✕ sits at its right. body
// is laid with no gap: each part keeps its own margins, as the CSS does.
func p1SheetFrame(c *ui.Context, k Ink, w, h, width float32, label string, head func(), body func(inner float32), closeIt func()) {
	p1SheetFrameHead(c, k, w, h, width, 27, label, head, body, closeIt)
}

// p1SheetFrameHead is p1SheetFrame with the head row's least height: a sheet
// whose title is the taller of the two (no avatar) has a 25-high head there.
func p1SheetFrameHead(c *ui.Context, k Ink, w, h, width, headH float32, label string, head func(), body func(inner float32), closeIt func()) {
	pw := min(width, w-40)
	inner := pw - 50
	// A nil closeIt is a sheet the scrim does not close (and with no ✕): the
	// scrim still takes the click, as a modal's does.
	scrim := func() {
		if closeIt != nil {
			closeIt()
		}
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(113).Background(k.Scrim).OnClick(scrim).Children(func() {
		panel := ui.Column(c).Width(pw).MaxHeight(h*0.9).Padding(22, 24).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
			Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1)))
		k.Panel(panel, "sheet").Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label(label).Children(func() {
			// .gs-sheet-head aligns its h2 and the x on their baselines: 27 tall at least.
			if head != nil {
				ui.Row(c).Width(inner).MinHeight(headH).AlignItems(ui.Center).Children(func() {
					head()
					ui.Spacer(c)
					if closeIt != nil {
						p1Close(c, k, closeIt)
					}
				})
			}
			ui.Scroll(c).Width(inner).MaxHeight(max(80, h*0.9-90)).Children(func() {
				ui.Column(c).Width(inner).Children(func() { body(inner) })
			})
		})
	})
}

// p1Close is .gs-x: a bare ✕ in ink-soft, 4/8 around it. Under a finger it takes its press
// further round it, into the head's own space (hit_slop.go).
func p1Close(c *ui.Context, k Ink, closeIt func()) {
	m := hitSlop(c, 27, 26, 8, 9)
	tapFeelIn(m.grow(ui.Box(c).Height(26+m.top+m.bottom), 0, 8, 0, 8).AlignItems(ui.Center).Justify(ui.Center).Label(lit("ProfileSheet.tsx", "Close")).OnClick(closeIt), k.Ink, 0, m).Children(func() {
		ui.Text(c, "✕").Font(Sans).FontSize(15).TextColor(k.InkSoft)
	})
}

// p1Title is .gs-sheet-head h2 in the ink theme. Alone in a head row it sits
// on the row's top (the head aligns h2 and ✕ on their baselines); call
// p1HeadTitle for that.
func p1Title(c *ui.Context, k Ink, title string) ui.Element {
	return ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Height(25).NoWrap()
}

// p1Btn is the sheet's buttons: "primary", "ghost" (boxed, the footer's),
// "revoke" (bare, rose), "act" (bare, ink-soft: a ghost on a row) and "actBold"
// (.gs-revoke.cr-acct-act: bare, bold, ink-soft).
func p1Btn(c *ui.Context, k Ink, label, tone string, disabled bool, do func()) ui.Element {
	var b ui.Element
	text := func(fg ui.Color, bold bool) {
		t := ui.Text(c, Caps(label)).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(fg).NoWrap()
		if bold {
			t.FontWeight(700)
		}
	}
	switch tone {
	case "primary":
		b = ui.Row(c).Height(29).Padding(0, 10).AlignItems(ui.Center).Background(k.Gold).Border(2, k.Rule).Shadow(2, 2, 0, 0, k.shadow(k.Rule)).Label(label).Children(func() { text(k.primaryInk(), true) })
	case "ghost":
		b = ui.Row(c).Height(29).Padding(0, 10).AlignItems(ui.Center).Background(k.Card).Border(2, k.Rule).Label(label).Children(func() { text(k.InkSoft, false) })
	default:
		fg, bold := k.InkSoft, tone == "actBold"
		if tone == "revoke" {
			fg, bold = k.legible(routeRose), true
		}
		b = ui.Row(c).Height(21).Padding(0, 7.5).AlignItems(ui.Center).Label(label).Children(func() { text(fg, bold) })
	}
	if disabled {
		b.Opacity(0.45)
	} else if do != nil {
		tapFeel(b.OnClick(do), k.Ink, 0)
	}
	return b
}

// p1Tabs is .cr-acct-tabs: 16 above, 4 below, a 2px line under the row that
// the open tab's 3px amber underline covers.
func p1Tabs(c *ui.Context, k Ink, w float32, current string, options []string, locked bool, pick func(string)) {
	ui.Box(c).Width(w).Height(27).Margin(16, 0, 0, 0).Children(func() {
		ui.Box(c).Absolute().Left(0).Top(25).Size(w, 2).Background(k.Rule)
		ui.Row(c).Absolute().Left(0).Top(0).Children(func() {
			for _, label := range options {
				text, underline := k.Muted, ui.Transparent
				if current == label {
					text, underline = k.Ink, k.Gold
				}
				tab := ui.Column(c).Label(label).Children(func() {
					ui.Box(c).Height(24).Padding(0, 8).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
						ui.Text(c, label).Font(Mono).FontSize(8.5).LetterSpacing(.51).TextColor(text).NoWrap()
					})
					ui.Box(c).FillWidth().Height(3).Background(underline)
				})
				if !locked {
					tapFeel(tab.OnClick(func() { pick(label) }), k.Ink, 0)
				}
			}
		})
	})
}

// p1Sub is .gs-sub on a sheet: 12px body in ink-soft.
func p1Sub(c *ui.Context, k Ink, text string) ui.Element {
	return ui.Text(c, text).Font(Sans).FontSize(12).TextColor(k.InkSoft)
}

// p1HeadTitle is a title with nothing beside it but the ✕: on the head's top.
func p1HeadTitle(c *ui.Context, k Ink, title string) {
	p1Title(c, k, title).AlignSelf(ui.Start)
}

// p1CardHead is a card's .gs-sheet-head whose title may wrap: the serif title
// and the ✕ on the head's top (baseline-aligned there), the ✕ 1 lower.
func p1CardHead(c *ui.Context, k Ink, w float32, title, closeLabel string, closeIt func()) {
	ui.Row(c).Width(w).AlignItems(ui.Start).Label(title).Children(func() {
		ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).LineHeight(25.0 / 18).TextColor(k.Ink).Wrap().Width(w - 29)
		tapFeel(ui.Box(c).Margin(1, 0, 0, 0).Height(26).Width(28).AlignItems(ui.Center).Justify(ui.Center).Label(closeLabel).OnClick(closeIt), k.Ink, 0).Children(func() {
			ui.Text(c, "✕").Font(Sans).FontSize(15).TextColor(k.InkSoft)
		})
	})
}

// p1Consequence is .cr-sheet .gs-consequence: 12.5/1.5 in ink-soft, 6 above.
func p1Consequence(c *ui.Context, k Ink, text string, w float32) {
	// 5 above and 1 under rather than 6 and 0: Inter's lines sit a pixel lower
	// in MyGo than in Chrome at 12.5/18.75; the box keeps its height.
	ui.Box(c).Width(w).Margin(5, 0, 1, 0).Children(func() {
		ui.Text(c, text).Font(Sans).FontSize(12.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(w)
	})
}
