package app

import "github.com/egoist/mygo/ui"

// The fork picker uses the ink treatment of .tf-panel, with its own width
// and scrolling list. The controls are the compact .cr-btn and .cr-chip.
func p3ForkFrame(c *ui.Context, k Ink, w, h float32, dismiss func(), body func(float32)) {
	if c.Shortcut(0, ui.KeyEscape) {
		dismiss()
		return
	}
	width := min(680, w-32)
	ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(110).Background(k.Scrim).OnClick(dismiss).Children(func() {
		gsLift(k, ui.Column(c).Width(width).MaxHeight(h*.82).Padding(14).Gap(10).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12))).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Role(ui.RoleDialog).Label("Fork team").Children(func() {
			body(width - 30)
		})
	})
}

func p3ForkHead(c *ui.Context, k Ink, dismiss func()) {
	ui.Row(c).FillWidth().Height(30).Gap(8).AlignItems(ui.Center).Children(func() {
		k.CrGlyph(c, "fork", k.Ink, 14)
		ui.Text(c, tsw(forkTSX, "FORK TEAM")).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1)
		tapFeel(ui.Box(c).Size(30, 30).Radius(k.R(5)).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Label("Close").OnClick(dismiss), k.Ink, k.R(5)).Children(func() {
			k.CrGlyph(c, "close", k.Ink, 14)
		})
	})
}

// p3ForkLabel is .tf-label: pixel 8 in muted, spaced 0.1em.
func p3ForkLabel(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(Mono).FontSize(8).LetterSpacing(.8).TextColor(k.Muted).NoWrap()
}

// p3ForkCheck is the GIT WORKTREE box: Chromium's own 13px checkbox, its accent fill when ticked.
func p3ForkCheck(c *ui.Context, k Ink, on bool) {
	box := ui.Box(c).Size(13, 13).Radius(k.R(2.5)).AlignItems(ui.Center).Justify(ui.Center)
	if on {
		box.Background(ui.RGB(0, 117, 255)).Children(func() { k.CrGlyph(c, "check", ui.RGB(255, 255, 255), 10) })
		return
	}
	box.Background(ui.RGB(255, 255, 255)).Border(1, ui.RGB(118, 118, 118))
}

func p3ForkInput(c *ui.Context, k Ink, key, label, placeholder string, value *string) ui.Element {
	return imeTextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
		Height(28).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Card).Border(1, k.Rule)
}

func p3ForkButton(c *ui.Context, k Ink, label, icon string, primary, disabled bool, click func()) {
	bg, border := k.Card, k.Rule
	if primary {
		bg, border = k.Gold, ui.Transparent
	}
	tapFeel(ui.Row(c).Height(20).Padding(0, 8).Gap(6).AlignItems(ui.Center).Radius(k.R(5)).Background(bg).Border(1, border).
		Label(label).Disabled(disabled).OnClick(click), k.Ink, k.R(5)).Children(func() {
		if icon != "" {
			k.CrGlyph(c, icon, k.inkOn(primary), 12)
		}
		ui.Text(c, label).Font(Mono).FontSize(8.5).LetterSpacing(.68).TextColor(k.inkOn(primary)).NoWrap()
	})
}
