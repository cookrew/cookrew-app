package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// THE SOURCE PICKER'S SHEET in its own dress (use/SourceSheet.tsx on
// grant-surface.css + use/source-picker.css, under the ink skin): a .gs-sheet
// 880 wide and min(680, 86vh) tall, the serif head with ↻ and ✕, the tabs on
// a hair rule (Arial: .sp-tab's font shorthand ends in `inherit` and is
// dropped, so the button keeps Chromium's own face), and the tiles in an
// auto-fill grid of 230px columns. Measured off ref-p3.mjs · source-sheet.

const (
	spColMin = 230
	spGap    = 16
	spArial  = "Arial, Helvetica, sans-serif"
)

func (s *Store) p3SourceSheet(c *ui.Context, k Ink, ww, wh float32, p *pickerState, props sourceSheetProps, held bool, closeIt func()) {
	if !held && c.Shortcut(0, ui.KeyEscape) {
		closeIt()
		return
	}
	heading := sourceHeading(props)
	sw := min(880, ww-40)
	sh := min(680, wh*.86)
	inner := sw - 50
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(300).Background(k.Scrim).OnClick(func() {
		if !held {
			closeIt()
		}
	}).Children(func() {
		gsLift(k, ui.Column(c).Width(sw).Height(sh).Padding(22, 24).Background(k.Card).Border(1, k.Hair2).Radius(k.R(12)).Clip()).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Role(ui.RoleDialog).Label(heading).Children(func() {
			ui.Row(c).Width(inner).Height(27).AlignItems(ui.Center).Children(func() {
				ui.Text(c, heading).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1)
				ui.Row(c).Gap(2).Children(func() {
					for _, b := range [][2]string{{"↻", "Refresh"}, {"✕", "Close"}} {
						act := s.readSources
						label := b[1]
						tapFeel(ui.Text(c, b[0]).Font(spArial).FontSize(16).TextColor(k.InkSoft).Padding(4, 8).Label(label).OnClick(func() {
							if label == "Close" {
								if !held {
									closeIt()
								}
								return
							}
							act(p)
						}), k.Ink, 0)
					}
				})
			})
			sub := "Opens as a card in this workspace’s artifacts."
			if props.Replacing {
				sub = "This card will show what you pick."
			}
			gsSub(c, k, sub, inner)
			s.spTabs(c, k, p, props, inner)
			if props.Error != "" {
				ui.Text(c, props.Error).Font(Sans).FontSize(12.5).TextColor(k.Wait).Wrap().Width(inner).Margin(10, 0, 0, 0).Label("alert: " + props.Error)
			}
			ui.Scroll(c).Width(inner).Grow(1).MinHeight(0).Margin(14, 0, 0, 0).Children(func() {
				ui.Column(c).Width(inner).Children(func() {
					if p.tab == "phone" {
						spNote(c, k, "Choose a window to fit to your phone. Other windows are not shared in this mode.", inner)
					}
					s.spBody(c, k, p, props, inner)
				})
			})
		})
	})
}

// spTabs is .sp-tabs: 18 apart over a hair rule, the chosen one underlined in the seal.
func (s *Store) spTabs(c *ui.Context, k Ink, p *pickerState, props sourceSheetProps, inner float32) {
	ui.Column(c).Width(inner).Margin(14, 0, 0, 0).Children(func() {
		// The tabs' words: the theme's own face where it has one (Glass's mono, POI's Plex
		// Sans); the renderer's Arial on Paper and every skin without a VI.
		face := spArial
		if k.VI != nil {
			face = k.face()
		}
		ui.Row(c).Width(inner).Gap(18).Role(ui.RoleTabList).Label("What to share").Children(func() {
			for _, t := range sourceTabs {
				if t[0] == "phone" && !props.PhoneScreen {
					continue
				}
				id, on := t[0], t[0] == props.Tab
				col, line := k.InkSoft, ui.Transparent
				if on {
					col, line = k.Ink, k.Seal
				}
				// AccessSelected tells assistive technology which tab is chosen without the window's
				// accent (the system blue) that Selected paints, which the renderer never draws.
				// Selected with a clear background hid it on the Mac only: on Windows it showed.
				tapFeel(ui.Column(c).Padding(8, 2, 0, 2).Role(ui.RoleTab).AccessSelected(on).Background(ui.Transparent).Label(t[1]).OnClick(func() { p.tab, p.tabChosen = id, true }), k.Ink, 0).Children(func() {
					ui.Text(c, t[1]).Font(face).FontSize(13.333).LineHeight(1.15).TextColor(col).NoWrap().Margin(0, 0, 8, 0)
					ui.Box(c).FillWidth().Height(2).Background(line)
				})
			}
		})
		// The tabs sit on the rule (margin-bottom -1): it is drawn under their own lines.
		ui.Box(c).Width(inner).Height(1).Background(k.Hair2).Margin(-1, 0, 0, 0)
	})
}

func spNote(c *ui.Context, k Ink, text string, inner float32) {
	ui.Text(c, text).Font(Sans).FontSize(13.5).LineHeight(1.5).TextColor(k.InkSoft).TextAlign(ui.Center).Wrap().
		MaxWidth(min(inner, 44*7.6)).AlignSelf(ui.Center).Margin(48, 0, 48, 0)
}

func (s *Store) spBody(c *ui.Context, k Ink, p *pickerState, props sourceSheetProps, inner float32) {
	body := sheetBody(p.load, p.tab)
	switch body.Kind {
	case "loading":
		spNote(c, k, "Looking at this machine’s screen…", inner)
	case "note":
		spNote(c, k, body.Text, inner)
	case "failed":
		ui.Column(c).Width(inner).Gap(10).AlignItems(ui.Center).Margin(44, 0, 44, 0).Role(ui.RoleStatus).Children(func() {
			ui.Text(c, body.Text).Font(Sans).FontSize(13.5).LineHeight(1.5).TextColor(k.InkSoft).TextAlign(ui.Center).Wrap().MaxWidth(min(inner, 46*7.6))
			tapFeel(ui.Box(c).MinHeight(36).Padding(0, 14).Margin(6, 0, 0, 0).AlignItems(ui.Center).Justify(ui.Center).Border(1, k.Seal).Radius(k.R(8)).
				Label("Try again").OnClick(func() { s.readSources(p) }), k.Ink, k.R(8)).Children(func() {
				ui.Text(c, "Try again").Font(Sans).FontSize(13).FontWeight(600).TextColor(k.Ink)
			})
		})
	case "remote":
		ui.Column(c).Width(inner).Margin(44, 0, 44, 0).Children(func() {
			s.remotePanelIn(c, k, inner, &p.acts, body.State, rpSheetPalette(k))
		})
	case "grid":
		s.spGrid(c, k, p, body.Sources, inner)
	}
}

// spGrid is .sp-grid: repeat(auto-fill, minmax(230px, 1fr)), 16 apart, 2 inside.
func (s *Store) spGrid(c *ui.Context, k Ink, p *pickerState, sources []useSource, inner float32) {
	w := inner - 4
	cols := max(1, int(math.Floor(float64((w+spGap)/(spColMin+spGap)))))
	colW := (w - float32(cols-1)*spGap) / float32(cols)
	thumbH := colW * 10 / 16
	ui.Column(c).Width(inner).Padding(2).Gap(spGap).Children(func() {
		for row := 0; row < len(sources); row += cols {
			line := sources[row:min(row+cols, len(sources))]
			// A row is as tall as its tallest tile; a grid item's two auto
			// tracks share what is left over, so a tile with no app line
			// has its name centred in a track grown by half the extra.
			nameH := float32(16.9)
			for _, src := range line {
				if src.App != nil && *src.App != src.Title {
					nameH = 16.9 + 14.3
				}
			}
			ui.Row(c).Width(w).Gap(spGap).AlignItems(ui.Start).Children(func() {
				for _, src := range line {
					s.spTile(c, k, p, src, colW, thumbH, nameH)
				}
			})
		}
	})
}

func (s *Store) spTile(c *ui.Context, k Ink, p *pickerState, src useSource, w, thumbH, rowNameH float32) {
	withApp := src.App != nil && *src.App != src.Title
	ownH := float32(16.9)
	if withApp {
		ownH += 14.3
	}
	extra := rowNameH - ownH
	tile := ui.Column(c).Width(w).Gap(7).Key("sp-tile-" + src.ID).Label(src.Title).Disabled(p.busy).DimDisabled(false)
	if p.busy {
		tile.Opacity(.55)
	} else {
		tapFeel(tile.OnClick(func() { s.pickSource(p, src) }), k.Ink, 0)
	}
	tile.Children(func() {
		ui.Box(c).Width(w).Height(thumbH).Radius(k.R(7)).Border(1, k.Hair2).Background(k.Paper2).Clip().AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if src.Thumb == nil {
				ui.Text(c, jsFirstUpper(src.Title)).Font(Sans).FontSize(28).FontWeight(600).TextColor(k.InkSoft)
			} else if img := p.thumb(src.ID, *src.Thumb); img != nil {
				ui.Image(c, img).Size(w-2, thumbH-2).Fit(ui.Contain)
			}
		})
		ui.Column(c).Width(w).Margin(extra*.75, 0, 0, 0).Children(func() {
			ui.Text(c, src.Title).Font(Sans).FontSize(13).LineHeight(1.3).TextColor(k.Ink).SingleLine().Width(w)
			if withApp {
				ui.Text(c, *src.App).Font(Sans).FontSize(11).LineHeight(1.3).TextColor(k.InkSoft).SingleLine().Width(w)
			}
		})
	})
}
