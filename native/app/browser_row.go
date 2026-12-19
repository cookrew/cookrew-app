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
			// .ags-mark in the ink: the seal's fill, its paper, 2px corners.
			sp.Background, sp.PaddingX, sp.Color, sp.Radius = k.SealFill, 1, k.OnSeal, 2
		}
		spans = append(spans, sp)
	}
	return ui.RichText(c, spans...)
}

// browserNode is BrowserNode: the card's chrome — its dot, name, the button
// that hands the page to a real browser and the address chip — over its still
// (or the page's glyph), and BROWSER with its tab count under it; zoomed out
// (mini) only its name. The canvas that holds cards is not ported, so this is
// the card as a part, for the views that place it.
func (s *Store) browserNode(c *ui.Context, k Ink, card Card, w, h float32, mini bool, open func()) ui.Element {
	if mini {
		return tapFeel(ui.Box(c).Size(w, h).Background(k.Card).Border(2, k.Rule).Shadow(3, 3, 0, 0, k.shadow(k.Rule)).Padding(8).AlignItems(ui.Center).Justify(ui.Center).
			Key("browser-node-"+card.ID).Label(card.Name).OnClick(open), k.Ink, 0).Children(func() {
			ui.Text(c, card.Name).Font(Mono).FontSize(10).LetterSpacing(.04).TextColor(k.Ink).TextAlign(ui.Center).MaxLines(5)
		})
	}
	tabs := len(browserTabs(card))
	return ui.Column(c).Size(w, h).Background(k.Card).Border(2, k.Rule).Shadow(3, 3, 0, 0, k.shadow(k.Rule)).Clip().Key("browser-node-" + card.ID).Children(func() {
		// The head: dot, name, open-in-browser, the address, ✕ (BrowserNode.tsx).
		ui.Row(c).FillWidth().Height(30).Padding(6, 10).Gap(7).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(k.Violet).Border(1.5, k.Rule)
			ui.Text(c, Caps(card.Name)).Font(Mono).FontSize(10).LetterSpacing(.6).TextColor(k.Ink).SingleLine().Shrink(1)
			ui.Box(c).Grow(1)
			s.p4ExternalButton(c, k, &card, card.URL)
			ui.Box(c).Height(18).Padding(2, 6).Background(k.Paper2).Border(1, k.Rule).MaxWidth(w * 0.55).AlignItems(ui.Center).Label(card.URL).Children(func() {
				ui.Text(c, shortURL(card.URL)).Font(Mono).FontSize(8.5).TextColor(k.Ink).SingleLine()
			})
			p4CardClose(c, k, card.ID, nil)
		})
		ui.Box(c).FillWidth().Height(2).Background(k.Rule)
		tapFeel(ui.Box(c).FillWidth().Grow(1).Label(card.Name).OnClick(open), k.Ink, 0).Children(func() {
			if img := s.browserStill(card.ID); img != nil {
				ui.Image(c, img).Fill().Fit(ui.Cover)
				return
			}
			ui.Column(c).Fill().Gap(8).AlignItems(ui.Center).Justify(ui.Center).Background(k.Paper2).Children(func() {
				k.CrGlyph(c, "browser", k.Violet, 34)
				ui.Text(c, Caps(shortURL(card.URL))).Font(Mono).FontSize(10).LetterSpacing(.1).TextColor(k.InkSoft).SingleLine()
			})
		})
		ui.Box(c).FillWidth().Height(2).Background(k.Rule)
		ui.Row(c).FillWidth().Height(18).Padding(4, 10).AlignItems(ui.Center).Justify(ui.SpaceBetween).Gap(8).Background(k.Paper2).Children(func() {
			status := "BROWSER"
			if tabs > 1 {
				status += fmt.Sprintf(" · %d TABS", tabs)
			}
			ui.Text(c, status).Font(Mono).FontSize(8).LetterSpacing(.1).TextColor(k.Muted).NoWrap()
			ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "CLICK TO ZOOM").Font(Mono).FontSize(7.5).LetterSpacing(.08).TextColor(k.Dim).NoWrap()
				k.CrGlyph(c, "expand", k.Dim, 9)
			})
		})
	})
}
