package app

import "github.com/egoist/mygo/ui"

// The wall's small sheets (.cr-ws-new and its parts, as the ink skin draws
// them): measured off the renderer (ref-p3.mjs · sandbox-share).

// p3WsFrame is .cr-wsw-sheet + .cr-ws-new: a 360 card, 12 inside, 8 between,
// hair-bordered and rounded 12, centred in the wall under the header (which
// the wall's scrim leaves undimmed).
func p3WsFrame(c *ui.Context, k Ink, w, h, width float32, label string, closeIt func(), body func(inner float32)) {
	width = min(width, w-32)
	h -= HeaderH
	ui.Box(c).Absolute().Left(0).Top(HeaderH).Size(w, h).ZIndex(105).Background(ui.RGB(16, 13, 8).Alpha(.55)).OnClick(closeIt).Children(func() {
		gsLift(k, ui.Column(c).Width(width).MaxHeight(h-32).Padding(12).Gap(8).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12))).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Role(ui.RoleDialog).Label(label).Children(func() {
			body(width - 26)
		})
	})
}

// p3WsHead is .cr-ws-new-head: pixel 8 capitals, spaced, in muted.
func p3WsHead(c *ui.Context, k Ink, text string, inner float32) {
	ui.Text(c, text).Font(Mono).FontSize(8).LetterSpacing(.96).LineHeight(1.25).TextColor(k.Muted).Padding(0, 2, 4, 2).Wrap().Width(inner)
}

// p3WsSay is .cr-ws-say: 12 / 1.4 body in ink; quiet is ink-soft at 0.7,
// refused is --danger's fallback (workspace-wall.css).
func p3WsSay(c *ui.Context, k Ink, text, tone string, inner float32) {
	col, alpha := k.Ink, float32(1)
	switch tone {
	case "quiet":
		col, alpha = k.InkSoft, .7
	case "refused":
		col = k.legible(p1Danger)
	}
	ui.Text(c, text).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(col).Opacity(alpha).Wrap().Width(inner)
}

// p3WsInput is .cr-ws-input: mono 12 on paper, a hair, rounded 3, 30 tall.
func p3WsInput(c *ui.Context, k Ink, key, label string, value *string) ui.Element {
	// The placeholder is unstyled in the CSS: Chromium's own grey.
	return imeTextInputBase(c.Key(key), value).Label(label).Placeholder(label).PlaceholderColor(ui.RGB(117, 117, 117)).
		Height(30).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(3)).FillWidth()
}

// p3WsCreate is .cr-ws-create: the amber act, pixel 9 capitals in ink, a rule, rounded 3, 26 tall; 0.4 when it cannot.
func p3WsCreate(c *ui.Context, k Ink, label string, disabled bool, click func()) ui.Element {
	b := tapFeel(ui.Box(c).Height(26).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Background(k.Gold).Border(1, k.Rule).Radius(k.R(3)).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click), k.Ink, k.R(3))
	if disabled {
		b.Opacity(.4)
	}
	return b.Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).LetterSpacing(.72).TextColor(k.OnGold).NoWrap()
	})
}

// p3WsButton is .cr-ws-cancel: pixel 9 capitals in muted, a hair, rounded 3, 26 tall, no fill.
func p3WsButton(c *ui.Context, k Ink, label string, disabled bool, click func()) ui.Element {
	b := tapFeel(ui.Box(c).Height(26).Padding(0, 10).AlignItems(ui.Center).Justify(ui.Center).Border(1, k.Hair2).Radius(k.R(3)).
		Label(label).Disabled(disabled).OnClick(click), k.Ink, k.R(3))
	return b.Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(9).LetterSpacing(.72).TextColor(k.Muted).NoWrap()
	})
}
