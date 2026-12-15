package app

import (
	"github.com/egoist/mygo/ui"
)

// p1NoteThumb is a note's own thumbnail on the artifacts stop: page-parts.tsx ·
// Page big in .zv-ip > .zv-th.zv-big.note (zoom.css) — 168×108, radius 8, the
// 0/6/18 shadow, the corner turned 18, and .zv-nt laid from its top: 14/12 in,
// 6 apart, the 13px glyph, the title, and the note's first line (or "empty
// note"), then its two rules. The parts are P4's p4ItemPage, measured in a
// card's strip, at the stop's scale; a .zv-th is no button, so nothing centres.
func (s *Store) p1NoteThumb(c *ui.Context, k Ink, t thing, L func(float64) float32, w, h float32) {
	line := ""
	if card := s.itemCard(t.ID); card != nil {
		line = zoomFirstNoteLine(card.Content)
	}
	if line == "" {
		line = "empty note"
	}
	ui.Box(c).Size(w, h).Radius(k.R(L(8))).Background(k.Card).Shadow(0, L(6), L(18), 0, k.shadow(k.Shadow)).Children(func() {
		ui.Column(c).Width(w).Padding(L(14), L(12), 0, L(12)).Gap(L(6)).Children(func() {
			ui.Image(c, p4NoteGlyph(k.InkSoft)).Size(L(13), L(13))
			ui.Text(c, t.Title).Font(k.face()).FontSize(L(13)).FontWeight(600).LineHeight(1.1).TextColor(k.Ink).SingleLine().Height(L(14.3)).Translate(0, -L(3))
			ui.Text(c, line).Font(k.mono()).FontSize(L(10)).LineHeight(1.2).TextColor(k.InkSoft).SingleLine().Height(L(12)).Translate(0, -L(1))
			ui.Box(c).FillWidth().Height(1).Background(k.Hair2).Margin(L(2), 0, 0, 0)
			ui.Box(c).FillWidth().Height(1).Background(k.Hair2).Margin(L(2), 0, 0, 0)
		})
		ui.Image(c, p4TurnedCorner(k, L(18))).Absolute().Right(0).Top(0).Size(L(18), L(18))
	})
}
