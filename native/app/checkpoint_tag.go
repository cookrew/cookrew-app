package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// The checkpoint rail in CHAT and LOG (CheckpointTimeline.tsx with tagOnly,
// CheckpointRowView.tsx, agent-roster.css · .cr-ckpt-*, full-views.css): of
// the rail only the tag naming the turn in view while scrolling — no bar, no
// ticks, no count, no list. It rides the turn's place in the identity space
// down the body's right edge, and fades when the scrolling stops (F1: 1.7s).
// At the live foot there is no tag.

const (
	tagIdle  = 1700 * time.Millisecond
	tagW     = 336.0
	tagRight = 32.0
	tagRowH  = 31.0 // 7 + the 17 label line + 7 (.cr-ckpt-row)
)

// fmtTokens is 999600 → "999.6k", 11200000 → "11.2M".
func fmtTokens(n float64) string {
	switch {
	case n >= 1_000_000:
		return jsToFixed(n/1_000_000, 1) + "M"
	case n >= 1_000:
		return jsToFixed(n/1_000, 1) + "k"
	}
	return jsToFixed(n, 0)
}

// boundaryLine is a divider under the focused row: ◆ compact, ⟲ rewind, ⇥ clear.
func boundaryLine(m TraceMarkerRow) string {
	switch m.Kind {
	case "compact":
		if m.PreTokens != nil && m.PostTokens != nil {
			return "◆ compact · " + fmtTokens(*m.PreTokens) + " → " + fmtTokens(*m.PostTokens)
		}
		return "◆ compact"
	case "rewind":
		to := 0
		if m.ToIndex != nil {
			to = *m.ToIndex
		}
		return "⟲ rewind · T" + itoa(to)
	}
	return "⇥ clear · earlier endpoints via lineage"
}

// checkpointTag draws the tag over the body's right edge; top and h are the rail's box.
func (s *Store) checkpointTag(c *ui.Context, k Ink, m *chatModel, w, top, h float32) {
	if !m.hasActive {
		s.deep.tagFocus = 0
		return
	}
	var row *CheckpointRow
	rows := rowsOfIndex(m.index)
	for i := range rows {
		if rows[i].Index == m.active {
			row = &rows[i]
		}
	}
	if row == nil {
		return
	}
	// F1: a change of focus is movement; the tag comes back and the clock restarts.
	// tagFocus is index+1: 0 is "none", and T0 is a checkpoint like any other.
	if s.deep.tagFocus != m.active+1 {
		s.deep.tagFocus, s.deep.tagSince = m.active+1, time.Now().UnixMilli()
		s.wakeAfter(tagIdle + 60*time.Millisecond)
	}
	opacity := float32(1)
	if time.Since(time.UnixMilli(s.deep.tagSince)) > tagIdle {
		opacity = 0
	}
	var under []TraceMarkerRow
	for _, mk := range markersOfIndex(m.index, nil) {
		if mk.AfterIndex == row.Index {
			under = append(under, mk)
		}
	}
	tw := float32(math.Min(tagW, float64(w)-48))
	y := top + float32(railAnchorTop(m.frac, float64(h))) - tagRowH/2
	title := checkpointRowTitle(*row, s.p2TitleMode())
	// The title's clip is what the row leaves it: 12/14 in, the dot (16) 10 off,
	// the T-index 7 off the title, and COMPACTED with its own 10 when shown.
	idxW, _ := c.MeasureText(0, ui.Span{Text: "T" + itoa(row.Index), Font: k.mono(), Size: 8, LetterSpacing: k.track(0.32)})
	titleW := tw - 26 - 10 - 16 - idxW - 7
	if row.Compacted {
		cw, _ := c.MeasureText(0, ui.Span{Text: "COMPACTED", Font: k.mono(), Size: 7.5, LetterSpacing: k.track(0.6)})
		titleW -= cw + 10
	}
	if row.RolledBack {
		arrow, _ := c.MeasureText(0, ui.Span{Text: "↶", Font: k.mono(), Size: 10})
		titleW -= arrow + 7
	}
	half := y - float32(math.Round(float64(y)))
	// MyGo lays the tag on whole pixels; the renderer keeps its half (a 31-tall
	// row centred on the anchor), so the box takes the fraction back. Its words
	// and dot do not: MyGo's mono already sits that half pixel low, so on the
	// whole-pixel grid they land where Chrome draws them.
	ui.Column(c).Absolute().Top(y).Left(w-tagRight-tw).Width(tw).Opacity(opacity).Translate(0, half).Key("ckpt-tag").Children(func() {
		r := ui.Row(c).Width(tw).Height(tagRowH).Padding(7, 14, 7, 12).Gap(10).AlignItems(ui.Center).Justify(ui.End).
			Background(k.GoldSoft).Radius(k.R(6)).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 2, 8, 0, k.shadow(ui.RGBA(40, 30, 15, 26.0/255))).
			Label("Checkpoint " + itoa(row.Index)).Children(func() {
			if row.Compacted {
				ui.Text(c, k.caps("COMPACTED")).Font(k.mono()).FontSize(7.5).LetterSpacing(k.track(0.6)).TextColor(k.Dim).NoWrap()
			}
			ui.Row(c).Gap(7).AlignItems(ui.Baseline).Shrink(1).MinWidth(0).Translate(0, -half).Children(func() {
				ui.Text(c, "T"+itoa(row.Index)).Font(k.mono()).FontSize(8).LetterSpacing(k.track(0.32)).TextColor(k.SealText).NoWrap()
				if row.RolledBack {
					ui.Text(c, "↶").Font(k.mono()).FontSize(10).TextColor(k.Gold).NoWrap()
				}
				s.p1MarqueeTitle(c, k, title, titleW, opacity > 0)
			})
			ui.Box(c).Size(16, 16).Translate(0, -half).Draw(func(p *ui.Painter, b ui.Rect) {
				d := ui.Rect{X: b.X + 2, Y: b.Y + 2, W: 12, H: 12}
				p.Fill(ui.Rect{X: d.X - 3, Y: d.Y - 3, W: 18, H: 18}, ui.RGBA(255, 214, 0, 56.0/255), k.RF(9))
				p.Fill(d, k.Gold, k.RF(6))
			})
			// The active row's amber edge, and its progress line (styles.css · ::after, .cr-ckpt-prog).
			ui.Box(c).Absolute().Right(0).Top(0).Size(3, tagRowH).Background(k.Gold).Radius(0, k.R(6), k.R(6), 0)
			ui.Box(c).Absolute().Left(12).Right(38).Bottom(3).Height(2).Background(k.Gold).Radius(k.R(2))
		})
		if row.RolledBack {
			r.Opacity(0.85)
		}
		for _, mk := range under {
			col := k.Ink
			if mk.Kind == "compact" {
				col = k.Gold
			}
			ui.Text(c, k.caps(boundaryLine(mk))).Font(k.mono()).FontSize(8).LetterSpacing(k.track(0.5)).TextColor(col).Width(tw).TextAlign(ui.Center).
				Padding(3, 6).Margin(1, 0).BorderWidth(1, 0).BorderColor(k.Hair2).Background(k.Card)
		}
	})
}

// wakeAfter asks for a frame after d (a fade that has to happen with nothing else moving).
func (s *Store) wakeAfter(d time.Duration) {
	if s.update == nil || s.ctx == nil {
		return
	}
	up, ctx := s.update, s.ctx
	time.AfterFunc(d, func() {
		if ctx.Err() == nil {
			up(func() {})
		}
	})
}
