package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// Files dragged over an agent in full (TerminalOverlay.tsx · dropReady,
// attach-drop-hint): the body is washed in the gold at 24% inside a 3px
// dashed seal-text edge, and a label in the middle says what a drop does —
// DROP TO ATTACH, or for a session served elsewhere ATTACHMENTS STAY HERE —
// THIS TEAM RUNS ELSEWHERE. A drop goes to the agent's terminal as its
// attachments (attachFilesToTerminal); a served one is refused.
// styles.css · .attach-drop-hint, its span: the card, a 2px rule, a 3px
// offset shadow of the rule, 10 16 in, 12px mono at .14em, the attach glyph.

// p2DropHint draws the hint w×h at the body's corner.
func (s *Store) p2DropHint(c *ui.Context, k Ink, w, h float32, served bool) {
	words := "DROP TO ATTACH"
	if served {
		words = "ATTACHMENTS STAY HERE — THIS TEAM RUNS ELSEWHERE"
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(5).PassThrough().HitTest(p6NoHit).
		Draw(func(p *ui.Painter, r ui.Rect) {
			p.Fill(r, k.Gold.Alpha(0.24), 0)
			p2DashedEdges(p, r, 3, 6, 3, k.SealText)
		}).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Row(c).Padding(10, 16).Gap(0).AlignItems(ui.Center).Background(k.Card).Border(2, k.Rule).
			Shadow(3, 3, 0, 0, k.shadow(k.Rule)).Children(func() {
			ui.Box(c).Size(14, 14).Translate(0, 0.5).Children(func() { k.CrGlyph(c, "attach", k.Ink, 14) })
			ui.Text(c, " "+words).Font(k.mono()).FontSize(12).LetterSpacing(k.track(1.68)).TextColor(k.Ink).NoWrap().Translate(0, -1)
		})
	})
}

// p2DashedEdges is Chrome's dashed border of width bw: on each edge, dashes
// of dash from corner to corner, the gaps stretched or shrunk from gap so a
// whole number fit, the corners each under one.
func p2DashedEdges(p *ui.Painter, r ui.Rect, bw, dash, gap float32, col ui.Color) {
	edge := func(l float32, put func(at, n float32)) {
		n := float32(math.Max(1, math.Round(float64((l+gap)/(dash+gap)))))
		g := float32(0)
		if n > 1 {
			g = (l - n*dash) / (n - 1)
		}
		for i := float32(0); i < n; i++ {
			put(i*(dash+g), dash)
		}
	}
	// Each dash is a path, so it lands where it falls (Fill keeps a rect on whole pixels; Chrome does not).
	dashAt := func(x, y, w, h float32) {
		var d ui.Path
		d.MoveTo(x, y).LineTo(x+w, y).LineTo(x+w, y+h).LineTo(x, y+h).Close()
		p.FillPath(&d, col)
	}
	edge(r.W, func(at, n float32) {
		dashAt(r.X+at, r.Y, n, bw)
		dashAt(r.X+at, r.Y+r.H-bw, n, bw)
	})
	edge(r.H, func(at, n float32) {
		dashAt(r.X, r.Y+at, bw, n)
		dashAt(r.X+r.W-bw, r.Y+at, bw, n)
	})
}
