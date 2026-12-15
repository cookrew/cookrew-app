package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// p2BigThumb is a browser or a note at the agent's sheet's size
// (page-parts.tsx · Page big; zoom.css · .zv-th, .zv-big; full-views.css ·
// .zv-fv-art > .zv-th): 168×108, 8 round, the 0 6 18 shadow and a hairline
// ring over it. A browser: its 20-tall bar on the second paper with the
// tint's initial and its host, a hairline under, the tint's block and two
// rules. A note: card paper with its corner turned (18), the glyph, its name
// in the serif, its first line, two rules. ×N when others share it.
func (s *Store) p2BigThumb(c *ui.Context, k Ink, t thing) ui.Element {
	return s.p2BigThumbSized(c, k, t, 168, 108, nil)
}

// p2BigThumbSized is p2BigThumb w×h; a browser's still (when there is one) shows its page under the bar.
func (s *Store) p2BigThumbSized(c *ui.Context, k Ink, t thing, w, h float32, still ui.ImageSource) ui.Element {
	return ui.Box(c).Size(w, h).Radius(k.R(8)).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Children(func() {
		if t.Kind == "note" {
			line := ""
			if card := s.itemCard(t.ID); card != nil {
				line = p2FirstNoteLine(card.Content)
			}
			if line == "" {
				line = "empty note"
			}
			ui.Column(c).Size(w, h).Padding(14, 12, 0, 12).Gap(6).Background(k.Card).Radius(k.R(8)).Clip().Children(func() {
				k.Glyph(c, "note", k.InkSoft, 13)
				ui.Text(c, t.Title).Font(k.face()).FontSize(13).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine()
				ui.Text(c, line).Font(k.mono()).FontSize(10).LineHeight(1.2).TextColor(k.InkSoft).SingleLine()
				ui.Box(c).Height(1).FillWidth().Background(k.Hair2).Margin(2, 0, 0, 0)
				ui.Box(c).Height(1).FillWidth().Background(k.Hair2).Margin(2, 0, 0, 0)
			})
			// The turned corner: the card cut away, the fold's hairline under it.
			ui.Box(c).Absolute().Right(0).Top(0).Size(18, 18).Draw(func(p *ui.Painter, r ui.Rect) {
				p.FillPath(new(ui.Path).MoveTo(r.X, r.Y).LineTo(r.X+r.W, r.Y).LineTo(r.X+r.W, r.Y+r.H).Close(), k.Paper)
				p.FillPath(new(ui.Path).MoveTo(r.X, r.Y).LineTo(r.X+r.W, r.Y+r.H).LineTo(r.X, r.Y+r.H).Close(), k.Hair2)
			})
		} else {
			tint := k.tintFill(t.ID)
			host := t.Title
			if t.Host != nil && *t.Host != "" {
				host = *t.Host
			}
			ui.Column(c).Size(w, h).Background(k.Paper).Radius(k.R(8)).Clip().Children(func() {
				ui.Row(c).Height(20).Padding(0, 0, 0, 8).Gap(6).AlignItems(ui.Center).Background(k.Paper2).
					BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
					ui.Box(c).Size(12, 12).Radius(k.R(6)).Background(tint).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
						ui.Text(c, itemInitial(t.Title)).Font(k.mono()).FontSize(7).FontWeight(600).LineHeight(1).TextColor(k.onTint(t.ID))
					})
					ui.Text(c, host).Font(k.mono()).FontSize(9.5).LineHeight(1).TextColor(k.InkSoft).NoWrap()
				})
				if still != nil {
					// Page.tsx big: the card's picture under the bar, from its top.
					ui.Image(c, still).FillWidth().Grow(1).Fit(ui.Cover).ObjectPosition(0.5, 0)
					return
				}
				ui.Column(c).Padding(9, 10).Gap(7).Children(func() {
					ui.Box(c).Height(24).FillWidth().Radius(k.R(2)).Background(tint).Opacity(0.85)
					ui.Box(c).Height(5).FillWidth().Radius(k.R(2)).Background(k.Hair2)
					ui.Box(c).Height(5).WidthPercent(70).Radius(k.R(2)).Background(k.Hair2)
				})
			})
		}
		// .zv-th::before: the hairline over the picture.
		ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).Radius(k.R(8)).InsetShadow(0, 0, 0, 1, k.Hair2).PassThrough()
		if n := len(t.owners); n > 1 {
			ui.Text(c, "×"+itoa(n)).Font(k.mono()).FontSize(10).FontWeight(600).LineHeight(1).TextColor(k.InkSoft).Absolute().Right(7).Bottom(6)
		}
	})
}

// p2FirstNoteLine is zoom-model.ts · firstNoteLine: the first line worth
// reading, its heading marks gone.
func p2FirstNoteLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		// /^#+\s*/ then .trim(): the marks off the front, then the space either side.
		if l := jsTrim(strings.TrimLeft(line, "#")); l != "" {
			return l
		}
	}
	return ""
}
