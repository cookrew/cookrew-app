package app

import "github.com/egoist/mygo/ui"

// THE GATE SHEET's dress (gate-sheet.css + team-fork.css · .tf-panel, under
// the ink skin): a 440 panel, a serif title, a dashed amber banner, the rail
// of diamonds, the gate-band family, and the 6-round pixel buttons. Measured
// off the renderer (ref-p3.mjs · gate-pay / gate-identify).

const gkPanelW = 440

// gkPanel is .gk-scrim + .tf-panel.gk-panel: the card and the body under the head.
func gkPanel(c *ui.Context, k Ink, w, h float32, label string, dismiss func(), body func(inner float32)) {
	if c.Shortcut(0, ui.KeyEscape) {
		dismiss()
		return
	}
	width := min(gkPanelW, w-32)
	scrim := ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(112).Background(k.Scrim)
	scrim.OnClick(dismiss)
	scrim.Children(func() {
		panel := ui.Column(c).Width(width).MaxHeight(min(h*.9, 760)).Padding(14).Gap(10).Background(k.Card).
			Border(1, k.Hair2).Radius(k.R(12)).Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).
			Role(ui.RoleDialog).Label(label)
		gsLift(k, panel).Children(func() { body(width - 28) })
	})
}

// gkHead is .tf-head: the serif title, the spacer, and the agents chip.
func gkHead(c *ui.Context, k Ink, title, chip string) {
	ui.Row(c).FillWidth().Height(25).AlignItems(ui.Center).Gap(8).Children(func() {
		ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1).SingleLine()
		if chip != "" {
			gkChip(c, k, chip, false, nil)
		}
	})
}

// gkBanner is .tf-banner: the price line, mono 8.5 capitals over amber, dashed.
func gkBanner(c *ui.Context, k Ink, line string, w float32) {
	if line == "" {
		return
	}
	ui.Box(c).FillWidth().Height(36).Padding(5, 8).Background(k.GoldSoft).Border(1, k.Rule).BorderStyle(ui.BorderDashed).Children(func() {
		ui.Text(c, line).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).LineHeight(1.5).TextColor(k.Ink).Wrap().Width(w - 16)
	})
}

// gkChip is .cr-chip: pixel 8.5 capitals in a rule, 4 round.
func gkChip(c *ui.Context, k Ink, label string, sel bool, click func()) ui.Element {
	bg := k.Paper2
	ch := ui.Box(c).Height(18).Padding(2, 6).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Border(1, k.Rule).Radius(k.R(4)).Label(label)
	if sel {
		ch.Background(k.Gold)
	}
	if click != nil && sel {
		ch.Shadow(1.5, 1.5, 0, 0, k.shadow(k.Seal))
	}
	if click != nil {
		ch.OnClick(click)
	}
	return ch.Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).TextColor(k.Ink).NoWrap()
	})
}

// gkBand is .gate-band: a 26 round glyph and two mono lines, a rule under it.
func gkBand(c *ui.Context, k Ink, variant string, b bandCopy, w float32) {
	bg, glyph := k.Paper2, k.Ink
	switch variant {
	case "402", "403-credit", "403-seat":
		bg, glyph = k.GoldSoft, k.Seal
	case "403":
		bg, glyph = ui.Hex("#f1e4e4"), k.Wait
	case "open":
		bg, glyph = ui.Hex("#e7f0e2"), k.Moss
	}
	ui.Row(c).FillWidth().Gap(9).Padding(11, 12).AlignItems(ui.Center).Background(bg).BorderWidth(0, 0, 1.5, 0).BorderColor(k.Rule).
		Key("band-" + variant + b.Said).Children(func() {
		ui.Box(c).Size(26, 26).Radius(k.R(13)).Border(1, k.Rule).Background(k.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, b.Glyph).Font(Sans).FontSize(12).TextColor(glyph)
		})
		ui.Column(c).Grow(1).MinWidth(0).Children(func() {
			ui.Text(c, b.Said).Font(k.mono()).FontSize(12.5).FontWeight(600).LineHeight(1.35).TextColor(k.Ink).Wrap().Width(w - 59)
			if b.Why != "" {
				ui.Text(c, b.Why).Font(k.mono()).FontSize(10.5).LineHeight(1.5).TextColor(k.InkSoft).Wrap().Width(w - 59)
			}
		})
	})
}

// gkSec is .gk-sec: a labelled block, a hair rule under it.
func gkSec(c *ui.Context, k Ink, label string, body func()) {
	ui.Column(c).FillWidth().Padding(10, 12).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(8).LetterSpacing(k.track(.64)).LineHeight(1).Height(10).TextColor(k.InkSoft).Margin(0, 0, 6, 0)
		body()
	})
}

// gkRow is .gk-row: a mono key 78 wide in ink-soft, then the value.
func gkRow(c *ui.Context, k Ink, key, value string, extra func()) {
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Padding(5, 0).Children(func() {
		ui.Text(c, key).Font(k.mono()).FontSize(10.5).LineHeight(1.25).TextColor(k.InkSoft).Width(78).NoWrap()
		ui.Text(c, value).Font(k.mono()).FontSize(11.5).FontWeight(600).LineHeight(1.25).TextColor(k.Ink).SingleLine()
		if extra != nil {
			extra()
		}
	})
}

// gkBtn is .cr-btn (ghost, or primary in amber): pixel capitals, 6 round.
func gkBtn(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, size, pad, gap := k.Card, float32(9.5), float32(10), float32(.76)
	if primary {
		bg, size, pad, gap = k.Gold, 8.5, 8, .68
	}
	b := ui.Box(c).Height(27).Padding(0, pad).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Border(1, k.Rule).Radius(k.R(6)).
		Label(label).Disabled(disabled).OnClick(click)
	if primary {
		b.BorderColor(ui.Transparent)
	}
	// mygo dims a disabled box itself (0.45); CSS's .cr-btn:disabled is 0.35.
	if disabled {
		b.Opacity(.78)
	}
	return b.Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(size).LetterSpacing(k.track(gap)).TextColor(k.Ink).NoWrap()
	})
}

// gkHint is .tf-hint: the custody line, mono 11 in amber-deep.
func gkHint(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(k.mono()).FontSize(11).LineHeight(1.3).TextColor(k.SealText).Wrap().Width(w).Margin(9, 0, 11, 0)
}

// gkFine is .gk-fine: a note under the chips, mono 10 in muted.
func gkFine(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(k.mono()).FontSize(10).TextColor(k.Muted).Padding(6, 12)
}

// gkFault is .gk-err: the two-voice strip, accuse in rose or apolog in amber.
func gkFault(c *ui.Context, k Ink, f payFault, w float32) {
	bg, edge := k.GoldSoft, k.Rule
	if f.Voice == "accuse" {
		bg, edge = ui.Hex("#f1e4e4"), k.Wait
	}
	ui.Column(c).FillWidth().Margin(8, 12, 8, 12).Padding(8, 10).Background(bg).Border(1.5, edge).Role(ui.RoleStatus).Children(func() {
		ui.Text(c, f.Title).Font(k.mono()).FontSize(11.5).FontWeight(700).TextColor(k.Ink).Wrap().Width(w - 20)
		ui.Text(c, f.Body).Font(k.mono()).FontSize(10.5).LineHeight(1.4).TextColor(k.InkSoft).Wrap().Width(w - 20)
	})
}

// gkRail is .gk-rail: 34 wide, a hair rule to the right, diamonds linked 2 apart.
func gkRail(c *ui.Context, k Ink, steps []walkStep) {
	ui.Column(c).Width(34).Padding(14, 0).BorderWidth(0, 1.5, 0, 0).BorderColor(k.Hair2).AlignItems(ui.Center).Children(func() {
		for i, st := range steps {
			node := ui.Column(c).AlignItems(ui.Center).Label(st.ID + " " + st.State)
			node.Children(func() {
				tick := ui.Box(c).Size(10, 10).Border(1.5, k.Rule).Background(k.Card).Rotate(45)
				switch st.State {
				case "done":
					tick.Background(k.Moss)
				case "now":
					tick.Background(k.Gold).Shadow(0, 0, 0, 3, k.shadow(k.GoldSoft))
				case "skip":
					tick.Background(ui.Transparent).BorderColor(k.Dim).BorderStyle(ui.BorderDashed)
				}
				if i < len(steps)-1 {
					ui.Box(c).Width(1.5).MinHeight(16).Grow(1).Margin(2, 0, 2, 0).Background(k.Hair2)
				}
			})
		}
	})
}
