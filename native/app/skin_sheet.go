package app

import (
	"math"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE SKIN PICKER in ⋯ (skins/SkinSheet.tsx, skin-sheet.css): the account's
// fourteen looks, each shown in its own ground, card, ink, theme colour and
// face. A press wears it at once and keeps it for the account
// (skin-sync.ts · chooseSkin); the sheet stays open to try another. Only its
// ✕ and Escape close it: the scrim does not.

// skinWorn is the skin the app wears ("ink" until the account's is read).
func (s *Store) skinWorn() string {
	if isSkinID(s.Skin) {
		return s.Skin
	}
	return "ink"
}

// showSkinSheet opens the picker (⋯ · Skin: …).
func (s *Store) showSkinSheet() {
	s.moreOpen = false
	s.skinSheet = true
}

// chooseSkin is skin-sync.ts · chooseSkin: worn first, then sent; a pick the
// Mac refuses (or that fails) goes back to the skin worn before.
func (s *Store) chooseSkin(id string) {
	before := s.Skin
	s.Skin = id
	pick, ok := s.src.(source.SkinPicker)
	if !ok {
		return
	}
	ctx := s.ctx
	go func() {
		held, err := pick.PickSkin(ctx, id)
		if err == nil && held != "" || s.update == nil {
			return
		}
		s.update(func() {
			if s.Skin != before {
				s.Skin = before
			}
		})
	}()
}

// groundReady repaints once a skin's texture has been drawn (skin_ground.go).
func (s *Store) groundReady() {
	if s.update != nil {
		s.update(func() {})
	}
}

func (s *Store) skinSheetView(c *ui.Context, k Ink, w, h float32) {
	if c.Shortcut(0, ui.KeyEscape) {
		s.skinSheet = false
		return
	}
	night := c.Theme().Dark
	narrow := w <= 480
	// .gs-scrim (20 px of padding) around .skin-sheet: min(760px, 100%), 22/24 inside, 90vh at most.
	sw := min(float32(760), w-40)
	inner := sw - 48 - 2
	cols := int(math.Floor(float64(inner+10) / 170))
	if narrow {
		cols = 2
	}
	cols = max(cols, 1)
	colW := (inner - float32(cols-1)*10) / float32(cols)
	worn := s.skinWorn()
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(120).Padding(20).Background(k.Scrim).
		AlignItems(ui.Center).Justify(ui.Center).OnClick(func() {}).Children(func() {
		ui.Scroll(c).Width(sw).MaxHeight(h*0.9).Background(k.Card).Border(1, k.Hair2).Radius(12).
			Shadow(0, 10, 28, 0, k.Shadow).Role(ui.RoleDialog).Label("Skin").Children(func() {
			ui.Column(c).Width(sw-2).Padding(22, 24).Children(func() {
				ui.Row(c).Width(inner).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "Skin").Font(Serif).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1)
					ui.Text(c, "✕").Font(Sans).FontSize(16).TextColor(k.Muted).Padding(4, 8).Label("Close").
						OnClick(func() { s.skinSheet = false })
				})
				ui.Text(c, "The whole app’s look, kept with your account: every Mac signed in to it, and every phone paired with them, wears the same one.").
					Font(Sans).FontSize(12.5).LineHeight(1.4).TextColor(k.Muted).Width(inner)
				ui.Column(c).Width(inner).Gap(10).Margin(14, 0, 10, 0).Role(ui.RoleRadioGroup).Label("Skins").Children(func() {
					for row := 0; row < len(skinCatalog); row += cols {
						ui.Row(c).Width(inner).Gap(10).AlignItems(ui.Stretch).Children(func() {
							for _, sk := range skinCatalog[row:min(row+cols, len(skinCatalog))] {
								s.skinPick(c, k, sk, sk.ID == worn, night, narrow, colW)
							}
						})
					}
				})
				ui.Text(c, "Wearing "+skinOf(worn).Name+".").Font(Sans).FontSize(11.5).TextColor(k.Muted).Margin(5, 0, 0, 0)
			})
		})
	})
}

// skinPick is one .skin-pick: the swatch, the name with its Chinese, the note, and the mode it keeps.
func (s *Store) skinPick(c *ui.Context, k Ink, sk skinInfo, on, night, narrow bool, w float32) {
	sw := skinSwatchOf(sk.ID, night)
	border := k.Hair2
	if on {
		border = k.Ink
	}
	b := ui.Column(c).Width(w).Gap(4).Padding(8, 8, 10, 8).Background(k.Card).Radius(10).Border(1, border).
		Role(ui.RoleRadio).Checked(on).Label(sk.Name).Tooltip(sk.Note).Key("skin-" + sk.ID).
		OnClick(func() { s.chooseSkin(sk.ID) })
	if on {
		// box-shadow: 0 0 0 1px ink — the border drawn twice as thick.
		b.Border(2, border)
	}
	b.Children(func() {
		// .skin-swatch: the skin's ground, a card in its ink and face, and its seal.
		ui.Box(c).Width(w-16).Height(72).Radius(6).Background(ParseColor(sw.Paper)).Border(1, ui.RGBA(127, 127, 127, 0.18)).Clip().Margin(0, 0, 4, 0).Children(func() {
			ui.Column(c).Absolute().Left(10).Top(12).Right(34).Bottom(12).Padding(0, 10).Gap(4).Justify(ui.Center).
				Radius(5).Background(ParseColor(sw.Card)).Shadow(0, 1, 3, 0, ui.RGBA(0, 0, 0, 0.12)).Children(func() {
				ui.Text(c, "Aa").Font(sw.Display).FontSize(17).FontWeight(600).LineHeight(1).TextColor(ParseColor(sw.Ink))
				bar := (w - 16 - 44 - 20)
				ui.Box(c).Width(bar * 0.7).Height(2).Radius(1).Background(ParseColor(sw.Muted)).Opacity(0.7)
				ui.Box(c).Width(bar * 0.45).Height(2).Radius(1).Background(ParseColor(sw.Muted)).Opacity(0.7)
			})
			ui.Box(c).Absolute().Right(9).Bottom(9).Size(18, 18).Radius(9).Background(ParseColor(sw.Accent)).
				AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				if on {
					CrGlyph(c, "check", ParseColor(sw.OnAccent), 11)
				}
			})
		})
		ui.Row(c).Width(w - 16).Gap(6).AlignItems(ui.Baseline).Children(func() {
			ui.Text(c, sk.Name).Font(Serif).FontSize(14).FontWeight(600).TextColor(k.Ink)
			ui.Text(c, sk.Zh).Font(Serif).FontSize(14).TextColor(k.Muted)
		})
		if !narrow {
			ui.Text(c, sk.Note).Font(Sans).FontSize(11.5).LineHeight(1.35).TextColor(k.Muted).Width(w - 16)
		}
		if sk.Mode != "both" {
			mode := "Always light"
			if sk.Mode == "dark" {
				mode = "Always dark"
			}
			ui.Text(c, Caps(mode)).Font(Mono).FontSize(10).LetterSpacing(0.4).TextColor(k.Muted).Margin(2, 0, 0, 0)
		}
	})
}
