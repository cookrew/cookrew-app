package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// The remote panel's dark dialog (use/remote.css · .rp-unlock-dialog >
// .rp-confirm), which UnlockDialog.tsx wears for the unlock sheet, the
// grant sheet and the grant prompt whatever the skin: a #1f1f24 card in the
// browser's modal layer, centred system-ui words, terracotta for the primary.
// Measured off the renderer (ref-p3.mjs · unlock-password / unlock-code).

const (
	rpFace    = "-apple-system, system-ui, Helvetica Neue, sans-serif"
	rpContent = 428.3 // .rp-confirm's max-width: 46ch of Inter 16
)

var (
	rpCard  = ui.Hex("#1f1f24")
	rpInk   = ui.Hex("#f4f4f5")
	rpSoft  = ui.Hex("#d4d4d8")
	rpSeal  = ui.Hex("#c8553d")
	rpLine  = ui.RGBA(255, 255, 255, .32)
	rpField = ui.RGB(118, 118, 118)
)

// rpDialog is .rp-unlock-dialog over its ::backdrop: the whole window dimmed,
// the card centred in it, Escape and the backdrop cancel unless busy.
func rpDialog(c *ui.Context, k Ink, ww, wh float32, z int, label string, busy bool, onCancel func(), body func(inner float32)) {
	if !busy && c.Shortcut(0, ui.KeyEscape) {
		onCancel()
		return
	}
	inner := min(float32(rpContent), ww-32-36)
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(z).Background(ui.RGBA(10, 10, 12, .6)).OnClick(func() {
		if !busy {
			onCancel()
		}
	}).Children(func() {
		// 16 / 18 inside; MyGo sets a line one pixel lower than Chrome, so the top gives one to the bottom.
		// Shrink-to-fit, as <dialog> and the prompt's grid both size it: as wide as its widest line, 46ch at most.
		ui.Column(c).MaxWidth(inner+36).MaxHeight(wh-32).Padding(15, 18, 17, 18).AlignItems(ui.Center).Background(rpCard).Radius(k.R(12)).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Role(ui.RoleDialog).Label(label).Children(func() { body(inner) })
	})
}

// rpText is a centred run of the dialog's words.
func rpText(c *ui.Context, text string, size, lh float32, weight int, col ui.Color, w float32) ui.Element {
	return ui.Text(c, text).Font(rpFace).FontSize(size).FontWeight(weight).LineHeight(lh).TextColor(col).
		TextAlign(ui.Center).Wrap().MaxWidth(w)
}

// rpButton is .rp-action (.rp-primary): 36 tall, 7/14, a faint ring, 9 round.
func rpButton(c *ui.Context, k Ink, label string, primary, disabled bool, click func()) ui.Element {
	b := ui.Box(c).MinHeight(36).Padding(0, 14).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(9)).Border(1, rpLine).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click)
	col := rpInk
	if primary {
		b.Background(rpSeal).BorderColor(ui.Transparent)
		col = ui.RGB(255, 255, 255)
	}
	if disabled {
		b.Opacity(.6)
	}
	return b.Children(func() {
		ui.Text(c, label).Font(rpFace).FontSize(13).FontWeight(600).LineHeight(1.2).TextColor(col).NoWrap()
	})
}

// rpInput is .rp-unlock-input on Chromium's own field: white, a grey hairline, 16 px words, 10 inside, 8 above and below.
func rpInput(c *ui.Context, k Ink, key, label string, value *string, w float32) ui.Element {
	return imeTextInputBase(c.Key(key), value).Label(label).Font("Arial, Helvetica, sans-serif").FontSize(16).
		TextColor(ui.RGB(0, 0, 0)).CaretColor(ui.RGB(0, 0, 0)).Background(ui.RGB(255, 255, 255)).Border(1, rpField).Radius(k.R(2)).
		Width(w).Height(42).Padding(0, 11).Margin(8, 0, 8, 0)
}

// rpLines draws the use/ line model in the dialog's dress (the lines are the
// same ones drawLines takes; only the look differs). The dialog is block
// flow, so the vertical margins between neighbours collapse to the larger:
// each line says its own, and only the gap the browser keeps is drawn.
func (s *Store) rpLines(c *ui.Context, k Ink, w float32, ls []uline, h lineHooks) {
	carry := float32(0) // the bottom margin of the line above, not yet drawn
	gap := func(top float32) {
		if g := max(carry, top); g > 0 {
			ui.Box(c).Width(1).Height(g)
		}
		carry = 0
	}
	step := 0
	for i := 0; i < len(ls); i++ {
		l := ls[i]
		switch l.Role {
		case "button", "primary":
			// .rp-actions: centred, wrapping, 8 apart, 6 above.
			gap(6)
			j := i
			ui.Row(c).MaxWidth(w).Gap(8).Wrap().Justify(ui.Center).Children(func() {
				for ; j < len(ls) && (ls[j].Role == "button" || ls[j].Role == "primary"); j++ {
					b := ls[j]
					off := h.disabled != nil && h.disabled(b.Act)
					rpButton(c, k, b.Text, b.Role == "primary", off, func() {
						if h.act != nil {
							h.act(b.Act)
						}
					}).Key("use-btn-" + b.Act + "-" + b.Text)
				}
			})
			i = j - 1
		case "title":
			gap(0)
			rpText(c, l.Text, 16, 1.3, 600, rpInk, w)
			carry = 6
		case "body", "said":
			gap(0)
			rpText(c, l.Text, 13.5, 1.5, 400, rpSoft, w)
		case "note":
			// .rp-note: the soft words at 0.85.
			gap(0)
			rpText(c, l.Text, 13.5, 1.5, 400, rpSoft, w).Opacity(.85)
		case "step":
			// .rp-unlock-steps: an <ol> (1em above and below), padded 1.5em,
			// its marker outside on the first line, the words left.
			if step == 0 {
				gap(13.5)
			}
			step++
			n := step
			ui.Row(c).Width(w).AlignItems(ui.Start).Children(func() {
				ui.Text(c, fmt.Sprintf("%d.", n)).Font(rpFace).FontSize(13.5).LineHeight(1.5).TextColor(rpSoft).
					Width(20.25).TextAlign(ui.End).Padding(0, 5, 0, 0)
				ui.Text(c, l.Text).Font(rpFace).FontSize(13.5).LineHeight(1.5).TextColor(rpSoft).Wrap().Width(w - 20.25)
			})
			if i+1 >= len(ls) || ls[i+1].Role != "step" {
				step, carry = 0, 13.5
			}
		case "label":
			gap(12)
			rpText(c, l.Text, 13.5, 1.5, 400, rpInk, w)
		case "error":
			gap(8)
			rpText(c, l.Text, 13.5, 1.5, 400, k.Wait, w).Label("alert: " + l.Text)
		case "words":
			gap(0)
			// .rp-unlock-words names the mono face, but .rp-confirm p's font shorthand outranks it: plain words.
			rpText(c, l.Text, 13.5, 1.5, 400, rpSoft, w)
		case "check":
			// .rp-unlock-remember: Chromium's checkbox, then the words (centred, as the card is), 10 under.
			gap(0)
			on := h.checked != nil && h.checked()
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Start).Label(l.Text).OnClick(func() { h.act(l.Act) }).Children(func() {
				box := ui.Box(c).Size(13, 13).Margin(3, 3, 3, 4).Radius(k.R(2.5)).AlignItems(ui.Center).Justify(ui.Center)
				if on {
					box.Background(ui.RGB(0, 117, 255)).Children(func() { k.CrGlyph(c, "check", ui.RGB(255, 255, 255), 10) })
				} else {
					box.Background(ui.RGB(255, 255, 255)).Border(1, rpField)
				}
				ui.Text(c, l.Text).Font(Sans).FontSize(13).LineHeight(1.4).TextColor(rpInk).TextAlign(ui.Center).Wrap().Width(w - 28)
			})
			carry = 10
		default:
			switch {
			case h.skip != nil && h.skip(l):
			case h.field != nil && len(l.Role) > 6 && l.Role[:6] == "field:":
				// An inline-block's margins never collapse: the field draws its own.
				gap(0)
				h.field(l.Role, w)
			default:
				gap(0)
				rpText(c, l.Text, 13.5, 1.5, 400, rpSoft, w)
			}
		}
	}
}

// rpPalette is remote.css's --rp-ink / --rp-soft / --rp-seal and the ring of a
// plain action: the dark defaults over a cast, or the sheet's own ink when
// the panel stands in the source picker (.sp-remote).
type rpPalette struct{ ink, soft, seal, ring ui.Color }

var rpDark = rpPalette{rpInk, rpSoft, rpSeal, rpLine}

func rpSheetPalette(k Ink) rpPalette { return rpPalette{k.Ink, k.InkSoft, k.Seal, k.Hair2} }

// rpPanel is .rp-panel: a 46ch grid, 8 apart, its items centred and as wide
// as their words; the actions 6 lower still (a grid's margins never collapse).
func (s *Store) rpPanel(c *ui.Context, k Ink, w float32, ls []uline, h lineHooks, pal rpPalette) {
	w = min(w, rpContent+36)
	ui.Column(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
		for i := 0; i < len(ls); i++ {
			l := ls[i]
			switch l.Role {
			// MyGo sets a line 1px lower than Chrome: the words give a pixel back, the boxes keep their place.
			case "title":
				rpText(c, l.Text, 16, 1.3, 600, pal.ink, w).Margin(-1, 0, 1, 0)
			case "body":
				rpText(c, l.Text, 13.5, 1.5, 400, pal.soft, w).Margin(-1, 0, 1, 0)
			case "note":
				rpText(c, l.Text, 13.5, 1.5, 400, pal.soft, w).Opacity(.85).Margin(-1, 0, 1, 0)
			case "said":
				rpText(c, l.Text, 12.5, 1.5, 400, pal.soft, w).Role(ui.RoleStatus).Margin(-1, 0, 1, 0)
			case "button", "primary":
				j := i
				ui.Row(c).MaxWidth(w).Gap(8).Wrap().Justify(ui.Center).Margin(6, 0, 0, 0).Children(func() {
					for ; j < len(ls) && (ls[j].Role == "button" || ls[j].Role == "primary"); j++ {
						b := ls[j]
						off := h.disabled != nil && h.disabled(b.Act)
						rpPanelButton(c, k, b.Text, b.Role == "primary", off, pal, func() {
							if h.act != nil {
								h.act(b.Act)
							}
						}).Key("use-btn-" + b.Act + "-" + b.Text)
					}
				})
				i = j - 1
			default:
				rpText(c, l.Text, 13.5, 1.5, 400, pal.soft, w)
			}
		}
	})
}

func rpPanelButton(c *ui.Context, k Ink, label string, primary, disabled bool, pal rpPalette, click func()) ui.Element {
	b := ui.Box(c).MinHeight(36).Padding(0, 14).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(9)).Border(1, pal.ring).
		Label(label).Disabled(disabled).DimDisabled(false).OnClick(click)
	col := pal.ink
	if primary {
		b.Background(pal.seal).BorderColor(ui.Transparent)
		col = ui.RGB(255, 255, 255)
	}
	if disabled {
		b.Opacity(.6)
	}
	return b.Children(func() {
		ui.Text(c, label).Font(rpFace).FontSize(13).FontWeight(600).LineHeight(1.2).TextColor(col).NoWrap()
	})
}
