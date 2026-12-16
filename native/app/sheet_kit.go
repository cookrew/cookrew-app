package app

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"
)

// The M12 sheets' state, one field on the Store (teamSheets), and the parts
// they share: a scrim, a panel with a head (team-fork.css · .tf-panel,
// .tf-head), chips (.cr-chip) and the footer's buttons.
type teamSheets struct {
	fork      *teamFork
	save      *teamSave
	imp       *importSheet
	device    *newDeviceSheet
	sandboxes *sandboxPanel
	artifact  *artifactSheet
	files     *filesSheet
	toast     string
}

// open reports whether any M12 sheet is up (the canvas's keys wait).
func (t *teamSheets) open() bool {
	return t.fork != nil || t.save != nil || t.imp != nil || t.device != nil || t.artifact != nil || t.files != nil
}

// later runs fn on a goroutine with a deadline and hands its answer to the UI thread.
func later[T any](s *Store, d time.Duration, fn func(context.Context) (T, error), then func(T, error)) {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, d)
		defer cancel()
		v, err := fn(ctx)
		s.update(func() { then(v, err) })
	}()
}

// sheetShell draws the scrim and a centred panel of width; Escape and a click
// outside call dismiss (nil: neither does).
func sheetShell(c *ui.Context, k Ink, w, h, width float32, label string, dismiss func(), body func(inner float32)) {
	if dismiss != nil && c.Shortcut(0, ui.KeyEscape) {
		dismiss()
		return
	}
	width = min(width, w-24)
	scrim := ui.Box(c).Absolute().Top(0).Left(0).Size(w, h).ZIndex(110).Background(ui.RGB(16, 13, 8).Alpha(.55))
	if dismiss != nil {
		scrim.OnClick(dismiss)
	}
	scrim.Children(func() {
		panel := ui.Column(c).Width(width).MaxHeight(h-32).Padding(14).Gap(10).Background(k.Card).Border(2, k.Rule).Radius(k.R(4)).
			Shadow(4, 4, 0, 0, k.shadow(k.Shadow))
		k.Panel(panel, "sheet").Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label(label).Children(func() {
			body(width - 32)
		})
	})
}

// sheetHead is .tf-head: an optional icon, the title in mono capitals, and a close.
func sheetHead(c *ui.Context, k Ink, icon, title string, onClose func()) {
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		if icon != "" {
			k.CrGlyph(c, icon, k.Ink, 14)
		}
		ui.Text(c, title).Font(Mono).FontSize(11).FontWeight(700).LetterSpacing(1.2).TextColor(k.Ink).Grow(1).SingleLine()
		if onClose != nil {
			tapFeel(ui.Box(c).Size(24, 24).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(3)).Border(1, k.Rule).Label("Close").OnClick(onClose), k.Ink, k.R(3)).Children(func() {
				k.CrGlyph(c, "close", k.Ink, 12)
			})
		}
	})
}

// chip is .cr-chip(.clickable)(.amber): on draws it lit.
func teamChip(c *ui.Context, k Ink, label string, on, disabled bool, click func()) ui.Element {
	bg, fg := k.Paper, k.Ink
	if on {
		bg, fg = k.Gold, k.OnGold
	}
	e := ui.Row(c).Height(24).Padding(0, 8).Gap(5).AlignItems(ui.Center).Radius(k.R(12)).Border(1, k.Rule).Background(bg).Label(label).
		Children(func() { ui.Text(c, label).Font(Mono).FontSize(10).LetterSpacing(.6).TextColor(fg).SingleLine() })
	if click != nil {
		return tapButton(e, fg, k.R(12), disabled, click)
	}
	if disabled {
		e.Opacity(tapDisabledOpacity)
	}
	return e
}

func sheetLabel(c *ui.Context, k Ink, s string) {
	ui.Text(c, s).Font(Mono).FontSize(9).LetterSpacing(1).TextColor(k.Muted)
}

func sheetLine(c *ui.Context, k Ink, s string, w float32, col ui.Color) {
	ui.Text(c, s).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(col).Wrap().Width(w)
}

// sheetInput is the sheets' one-line field.
func sheetInput(c *ui.Context, k Ink, key, label, placeholder string, value *string) ui.Element {
	return imeTextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
		Height(32).Padding(0, 8).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Paper).Border(1, k.Rule).Radius(k.R(3))
}
