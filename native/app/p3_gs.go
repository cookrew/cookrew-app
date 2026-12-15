package app

import "github.com/egoist/mygo/ui"

// The gs-* sheet primitives as the app wears them (grant-surface.css, then
// team-fork.css's .cr-sheet dress, then the ink skin's sheet look): measured
// off the renderer's computed styles on the reference page (ref-p3.mjs dumps
// them beside each shot). Sheets that are .gs-sheet.cr-sheet in TS draw with
// these: the import sheet, its gate, the unlock sheets, the sandbox share.

// gsLift is the ink skin's --lift: a hairline drop and a long soft one.
func gsLift(k Ink, e ui.Element) ui.Element {
	// The theme's sheet over the scrim (Glass's glass, marked at its corners); the lifted card elsewhere.
	return k.Panel(e.Shadow(0, 1, 2, 0, k.shadow(ui.RGBA(40, 30, 15, .06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGBA(40, 30, 15, .1))), "sheet")
}

// gsSheet is .gs-scrim.cr-sheet + .gs-sheet(.gs-small).cr-sheet: the ink
// scrim, and a card 420 (small) or 560 wide, padded 22/24, centred.
func gsSheet(c *ui.Context, k Ink, w, h, width float32, z int, label string, dismiss func(), body func(inner float32)) {
	if dismiss != nil && c.Shortcut(0, ui.KeyEscape) {
		dismiss()
		return
	}
	width = min(width, w-40)
	scrim := ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(z).Background(k.Scrim)
	if dismiss != nil {
		scrim.OnClick(dismiss)
	}
	scrim.Children(func() {
		sheet := ui.Column(c).Width(width).MaxHeight(h*.9).Padding(22, 24).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Role(ui.RoleDialog).Label(label)
		sheet = gsLift(k, sheet)
		sheet.Children(func() {
			ui.Scroll(c).Width(width - 50).Children(func() {
				ui.Column(c).Width(width - 50).Children(func() { body(width - 50) })
			})
		})
	})
}

// gsHead is .gs-sheet-head: the serif title and the ✕, on one baseline.
func gsHead(c *ui.Context, k Ink, title string, onClose func()) {
	ui.Row(c).FillWidth().Height(27).Children(func() {
		ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Height(25).Grow(1)
		if onClose != nil {
			ui.Text(c, "✕").Font("Arial, Helvetica, sans-serif").FontSize(16).TextColor(k.InkSoft).Padding(4, 8).Margin(1, 0, 0, 0).
				Label("Close").OnClick(onClose)
		}
	})
}

// gsSub is .gs-sub: 12px body in ink-soft.
func gsSub(c *ui.Context, k Ink, text string, w float32) ui.Element {
	return ui.Text(c, text).Font(Sans).FontSize(12).LineHeight(1.25).TextColor(k.InkSoft).Wrap().Width(w)
}

// gsShelfTitle is .gs-sub.isv-shelf-title: the same line, bold capitals, spaced.
func gsShelfTitle(c *ui.Context, k Ink, text string, w float32) ui.Element {
	return ui.Text(c, Caps(text)).Font(Sans).FontSize(12).FontWeight(700).LetterSpacing(1.2).LineHeight(1.25).TextColor(k.InkSoft).
		Wrap().Width(w)
}

// gsInput is .gs-input in the ink look: mono 12 on paper, a rule, 8 round.
func gsInput(c *ui.Context, k Ink, key, label, placeholder string, value *string) ui.Element {
	in := imeTextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
		Height(36).Padding(0, 11).Font(k.mono()).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(k.R(8))
	if k.VI != nil && k.VI.Shape.Shadow == "none" {
		in = k.sunken(in)
	}
	return in
}

// gsFoot is .gs-sheet-foot: the buttons, right-aligned, 18 under the body.
func gsFoot(c *ui.Context, children func()) {
	ui.Row(c).FillWidth().Margin(18, 0, 0, 0).Justify(ui.End).AlignItems(ui.Center).Gap(10).Children(children)
}

// gsButton is .cr-sheet .gs-primary / .gs-ghost: pixel capitals in a 2px
// rule; the primary is amber, bold, with a hard 2px shadow.
func gsButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	bg, fg, weight, edge := k.Card, k.InkSoft, 400, float32(2)
	if primary {
		bg, fg, weight = k.Gold, k.OnGold, 700
	}
	if k.VI != nil {
		edge = 1
		fg = k.Ink
		if primary {
			fg = k.OnGold
		}
	}
	b := ui.Box(c).Height(29).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Background(bg).Border(edge, k.Rule).
		Label(label).Disabled(disabled).OnClick(click)
	if primary && k.VI == nil {
		b.Shadow(2, 2, 0, 0, k.shadow(k.Rule))
	}
	if k.VI != nil {
		b = k.raised(b)
	}
	if disabled {
		b.Opacity(.45)
	}
	return b.Children(func() {
		ui.Text(c, k.caps(label)).Font(k.mono()).FontSize(9.5).FontWeight(weight).LetterSpacing(k.track(.76)).TextColor(fg).NoWrap()
	})
}

// gsTeamRow is .isv-team: a 1px hair box, the name at 16 and a softer line under it.
func gsTeamRow(c *ui.Context, k Ink, key, name, meta, off string, disabled bool, click func()) {
	row := ui.Column(c).FillWidth().Padding(10, 12).Border(1, k.Hair2).Key(key).Label(name).Disabled(disabled).OnClick(click)
	if disabled {
		row.Opacity(.55)
	}
	row.Children(func() {
		ui.Text(c, name).Font(Sans).FontSize(16).FontWeight(600).LineHeight(1.25).TextColor(k.Ink).SingleLine().Margin(0, 0, 3, 0)
		ui.Text(c, meta).Font(Sans).FontSize(12.5).LineHeight(1.2).TextColor(k.Ink).Opacity(.7).SingleLine()
		if off != "" {
			ui.Text(c, off).Font(Sans).FontSize(12.5).TextColor(k.Seal)
		}
	})
}

// gsPasteError is .cr-sheet .gs-paste-error: mono rose words in a dashed rose box.
func gsPasteError(c *ui.Context, k Ink, text string, w float32) {
	rose := k.Wait
	ui.Box(c).FillWidth().Margin(8, 0, 0, 0).Padding(6, 9).Border(1.5, rose).BorderStyle(ui.BorderDashed).
		Background(ui.RGBA(220, 38, 38, .06)).Role(ui.RoleStatus).Children(func() {
		ui.Text(c, text).Font(k.mono()).FontSize(11).LineHeight(1.3).TextColor(rose).Wrap().Width(w - 21)
	})
}
