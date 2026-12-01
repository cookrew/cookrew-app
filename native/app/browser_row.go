package app

import (
	"context"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// One browser on the board (BrowserRow.tsx) and its card (nodes/BrowserNode.tsx).
// Both bind what the canvas card shows: the card's still for the picture and
// its showing tab for the address, so the board shows the page the canvas
// does. No still yet: the browser glyph stands in.

// rowStill is a card's still, asked for once (browser:snapshot; /api/browser/:id/thumb).
type rowStill struct {
	img   ui.ImageSource
	asked bool
}

func (s *Store) browserStill(id string) ui.ImageSource {
	if s.browser.stills == nil {
		s.browser.stills = map[string]*rowStill{}
	}
	st := s.browser.stills[id]
	if st == nil {
		st = &rowStill{}
		s.browser.stills[id] = st
	}
	if st.asked {
		return st.img
	}
	st.asked = true
	casts, ok := s.src.(source.Casts)
	if !ok || s.ctx == nil || s.update == nil {
		return nil
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		jpeg, err := casts.BrowserStill(ctx, id)
		if err != nil || len(jpeg) == 0 {
			return
		}
		if img, err := ui.DecodeImage(jpeg); err == nil {
			s.update(func() { st.img = img })
		}
	}()
	return nil
}

// workspaceName is a workspace's name on this machine ("" when it is not known).
func (s *Store) workspaceName(id string) string {
	for _, ws := range s.localWorkspaces() {
		if ws.ID == id {
			return ws.Name
		}
	}
	return ""
}

// marked is a run of text with the searched words marked (.ags-mark).
func marked(c *ui.Context, k Ink, parts []markPart, font string, size float32, color ui.Color) ui.Element {
	spans := make([]ui.Span, 0, len(parts))
	for _, p := range parts {
		sp := ui.Span{Text: p.text, Font: font, Size: size, Color: color}
		if p.mark {
			sp.Background, sp.PaddingX, sp.Color = k.Gold, 1, k.Ink
		}
		spans = append(spans, sp)
	}
	return ui.RichText(c, spans...)
}

func chip(c *ui.Context, k Ink, text string, violet bool) {
	bg, fg := k.Paper3, k.InkSoft
	if violet {
		bg, fg = k.VioletSoft, k.Violet
	}
	ui.Box(c).Height(16).Padding(0, 5).Radius(3).Background(bg).AlignItems(ui.Center).Children(func() {
		ui.Text(c, text).Font(Mono).FontSize(9).FontWeight(600).LetterSpacing(.6).TextColor(fg).NoWrap()
	})
}

func browserGlyph(c *ui.Context, k Ink, w, h float32) ui.Element {
	return ui.Box(c).Size(w, h).Background(k.Paper).Border(1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Icon(c, IconOf("fv-browser")).Size(18, 18).TextColor(k.Dim)
	})
}

// browserRow is BrowserRow: the card's name and chips, its still, and its
// showing page — or, while the board is searched, its sites with the words marked.
func (s *Store) browserRow(c *ui.Context, k Ink, card Card, workspaceName, query string, open func()) {
	tab := activeBrowserTab(card)
	tabCount := len(browserTabs(card))
	terms := termsOf(query)
	searching := query != ""
	ui.Row(c).FillWidth().Padding(6, 8).Gap(9).AlignItems(ui.Start).Background(k.Paper2).Radius(4).
		Key("browser-row-" + card.ID).Label(card.Name).OnClick(open).Children(func() {
		ui.Box(c).Size(28, 28).Radius(4).Background(k.Paper3).Border(1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Icon(c, IconOf("fv-browser")).Size(15, 15).TextColor(k.Ink)
		})
		ui.Column(c).Grow(1).MinWidth(0).Gap(5).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				if searching {
					marked(c, k, markParts(card.Name, terms), Serif, 14, k.Ink).FontWeight(600).SingleLine()
				} else {
					ui.Text(c, card.Name).Font(Serif).FontWeight(600).FontSize(14).TextColor(k.Ink).SingleLine()
				}
				chip(c, k, "BROWSER", false)
				if tabCount > 1 {
					chip(c, k, fmt.Sprintf("%d TABS", tabCount), false)
				}
				if workspaceName != "" {
					chip(c, k, workspaceName, true)
				}
			})
			align := ui.Center
			if searching {
				align = ui.Start
			}
			ui.Row(c).FillWidth().Gap(10).AlignItems(align).Children(func() {
				if img := s.browserStill(card.ID); img != nil {
					ui.Image(c, img).Size(108, 60).Fit(ui.Cover).Border(1.5, k.Hair2).Label(card.Name)
				} else {
					browserGlyph(c, k, 108, 60)
				}
				if !searching {
					line := tab.URL
					if tab.Title != "" {
						line = tab.Title + " — " + tab.URL
					}
					ui.Text(c, line).Font(Mono).FontSize(11).TextColor(k.Ink).SingleLine().Grow(1).MinWidth(0)
					return
				}
				lines, hidden := siteLines(card, query, sitesShown)
				ui.Column(c).Grow(1).MinWidth(0).Gap(5).Children(func() {
					for _, l := range lines {
						ui.Column(c).FillWidth().Gap(1).Children(func() {
							if len(l.title) > 0 {
								marked(c, k, l.title, Sans, 12, k.Ink).SingleLine()
							}
							marked(c, k, l.url, Mono, 11, k.InkSoft).MaxLines(2)
						})
					}
					if hidden > 0 {
						site := "sites"
						if hidden == 1 {
							site = "site"
						}
						ui.Text(c, fmt.Sprintf("+ %d more %s", hidden, site)).Font(Mono).FontSize(10.5).TextColor(k.Muted).Margin(0, 0, 0, 10)
					}
				})
			})
		})
	})
}

// browserNode is BrowserNode: the card's chrome — its dot, name and address
// chip — over its still, and BROWSER with its tab count under it; zoomed out
// (mini) only its name. The canvas that holds cards is not ported, so this is
// the card as a part, for the views that place it.
func (s *Store) browserNode(c *ui.Context, k Ink, card Card, w, h float32, mini bool, open func()) ui.Element {
	if mini {
		return ui.Box(c).Size(w, h).Radius(6).Background(k.Card).Border(1.5, k.Hair2).Padding(8).AlignItems(ui.Center).Justify(ui.Center).
			Key("browser-node-" + card.ID).Label(card.Name).OnClick(open).Children(func() {
			ui.Text(c, card.Name).Font(Serif).FontSize(14).FontWeight(600).TextColor(k.Ink).TextAlign(ui.Center).MaxLines(3)
		})
	}
	tabs := len(browserTabs(card))
	return ui.Column(c).Size(w, h).Radius(6).Background(k.Card).Border(1.5, k.Hair2).Clip().Key("browser-node-" + card.ID).Children(func() {
		ui.Row(c).FillWidth().Height(28).Padding(0, 8).Gap(6).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Box(c).Size(7, 7).Radius(3.5).Background(tintOf(card.ID))
			ui.Text(c, card.Name).Font(Mono).FontSize(10).FontWeight(600).TextColor(k.Ink).SingleLine().Grow(1).MinWidth(0)
			ui.Box(c).Height(16).Padding(0, 5).Radius(3).Background(k.Paper3).MaxWidth(w * 0.45).AlignItems(ui.Center).Label(card.URL).Children(func() {
				ui.Text(c, shortURL(card.URL)).Font(Mono).FontSize(9).TextColor(k.InkSoft).SingleLine()
			})
		})
		ui.Box(c).FillWidth().Grow(1).Label(card.Name).OnClick(open).Children(func() {
			if img := s.browserStill(card.ID); img != nil {
				ui.Image(c, img).Fill().Fit(ui.Cover)
				return
			}
			ui.Column(c).Fill().Gap(6).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				ui.Icon(c, IconOf("fv-browser")).Size(22, 22).TextColor(k.Dim)
				ui.Text(c, Caps(shortURL(card.URL))).Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted).SingleLine()
			})
		})
		ui.Row(c).FillWidth().Height(22).Padding(0, 8).AlignItems(ui.Center).Justify(ui.SpaceBetween).Background(k.Paper2).Children(func() {
			status := "BROWSER"
			if tabs > 1 {
				status += fmt.Sprintf(" · %d TABS", tabs)
			}
			ui.Text(c, status).Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted)
			ui.Text(c, "CLICK TO ZOOM ⤢").Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted)
		})
	})
}
