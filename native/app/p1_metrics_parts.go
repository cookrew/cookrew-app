package app

import (
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The lower half of MetricsPanel.tsx (agent-roster.css · .metrics-*), P1.

const (
	p1LatHeadH = 20.0 // .metrics-latency-head: 3/10 in, the 9.5 line, its rule
	p1LatThH   = 17.5 // the column heads: 4/6 in, the 6.5 line, a hairline
	p1LatRowH  = 43.0 // a row: 5 in, the label's line, its slug, 5, a hairline
	p1DayH     = 17.0 // .metrics-day
	p1EventH   = 37.0 // .metrics-row: the time wraps to two 13px lines
)

func p1LatencyHeight(rows int) float32 {
	return 2 + p1LatHeadH + p1LatThH + float32(rows)*p1LatRowH - 0.5 // the last row has no rule
}

func p1TimelineHeight(events []source.MetricEvent) float32 {
	if len(events) == 0 {
		// The empty line (p1EmptyRow): 10 in at its top and its 16px line under it, inside the
		// timeline's 1px line. It drew at 2 tall and fell outside the sheet (Test Line, 0.7.18).
		return 2 + p1EmptyRow
	}
	h := float32(2)
	day := ""
	for _, e := range events {
		if d := p1DayLabel(e.Timestamp); d != day {
			day, h = d, h+p1DayH
		}
		h += p1EventH
	}
	return h
}

// The renderer's en-US clock: toLocaleTimeString 2-digit hour and minute, and
// toLocaleDateString month short and day.
func p1TimeLabel(ms int64) string { return time.UnixMilli(ms).Local().Format("03:04 PM") }
func p1DayLabel(ms int64) string  { return time.UnixMilli(ms).Local().Format("Jan 2") }

// p1KindInk is the category colour of a glyph (data-kind).
func p1KindInk(k Ink, t string) ui.Color {
	switch kindFor(t) {
	case "create":
		return k.Moss
	case "remove":
		return routeRose
	case "fork":
		return k.Violet
	case "switch":
		return k.SealText
	}
	return k.InkSoft
}

// p1LatencyTable is .metrics-latency: the head, the column heads, a row per type,
// worst tail first. Columns: 42% the event, 10% N, 12% each percentile, MAX the rest.
func p1LatencyTable(c *ui.Context, k Ink, w, h float32, rows []p1LatencyRow, truncated bool) {
	iw := w - 2
	cols := []float32{iw * .42, iw * .10, iw * .12, iw * .12, iw * .12}
	cols = append(cols, iw-cols[0]-cols[1]-cols[2]-cols[3]-cols[4])
	timed := 0
	for _, r := range rows {
		timed += r.Stats.Count
	}
	ui.Column(c).Width(w).Height(h).Padding(1).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		sub := strconv.Itoa(timed) + " timed events"
		if truncated {
			sub += " in this slice"
		}
		ui.Row(c).Width(iw).Height(p1LatHeadH).Padding(0, 10, 1, 10).Gap(8).AlignItems(ui.Center).Background(k.Paper3).
			InsetShadow(0, -1, 0, 0, k.Hair2).Children(func() {
			ui.Text(c, k.caps("LATENCY")).Font(k.mono()).FontSize(7.5).LetterSpacing(k.track(.6)).TextColor(k.InkSoft).NoWrap()
			ui.Box(c).Grow(1).AlignItems(ui.End).Children(func() {
				ui.Text(c, sub).Font(k.mono()).FontSize(9.5).TextColor(k.Muted).NoWrap()
			})
		})
		ui.Scroll(c).Width(iw).Height(h - 2 - p1LatHeadH).Children(func() {
			ui.Column(c).Width(iw).Children(func() {
				heads := []string{"EVENT", "N", "P50", "P95", "P98", "MAX"}
				ui.Row(c).Width(iw).Height(p1LatThH).Children(func() {
					for i, head := range heads {
						col := k.Muted
						if i == 3 || i == 4 {
							col = k.Ink
						}
						cell := ui.Box(c).Width(cols[i]).Height(p1LatThH).Padding(4, 6, 0, 6)
						if i == 0 {
							cell.Padding(4, 6, 0, 10)
						} else {
							cell.AlignItems(ui.End)
						}
						if i == 4 {
							p1P98(cell, k)
						}
						cell.Children(func() {
							ui.Text(c, head).Font(k.mono()).FontSize(6.5).LetterSpacing(k.track(.39)).TextColor(col).NoWrap()
						})
					}
				})
				ui.Box(c).Width(iw).Height(1).Background(k.Hair2).Margin(-1, 0, 0, 0)
				for n, r := range rows {
					p1LatencyRowView(c, k, cols, r, n == len(rows)-1)
				}
			})
		})
	})
}

func p1LatencyRowView(c *ui.Context, k Ink, cols []float32, r p1LatencyRow, last bool) {
	meta := eventMeta(r.Type)
	// The cells share one baseline (a 16px strut's): each text box sits where its size puts it.
	value := func(text string, w, size float32, weight int, col ui.Color, top float32) {
		cell := ui.Box(c).Width(w).Height(p1LatRowH).Padding(top, 6, 0, 6).AlignItems(ui.End)
		if col == k.SealText {
			p1P98(cell, k)
		}
		cell.Children(func() {
			ui.Text(c, text).Font(k.mono()).FontSize(size).FontWeight(weight).TextColor(col).NoWrap()
		})
	}
	ui.Row(c).Width(cols[0] + cols[1] + cols[2] + cols[3] + cols[4] + cols[5]).Height(p1LatRowH).Label(r.Label + " " + r.Type).Children(func() {
		ui.Box(c).Width(cols[0]).Height(p1LatRowH).Padding(0, 6, 0, 10).Children(func() {
			ui.Box(c).Absolute().Left(10).Top(11.5).Children(func() { k.CrGlyph(c, meta.Icon, p1KindInk(k, r.Type), 11) })
			ui.Box(c).Absolute().Left(26).Top(10.5).Children(func() {
				ui.Text(c, r.Label).Font(k.mono()).FontSize(11).FontWeight(600).TextColor(k.Ink).NoWrap()
			})
			ui.Box(c).Absolute().Left(26).Top(25.5).Width(cols[0] - 32).Opacity(.75).Children(func() {
				ui.Text(c, r.Type).Font(k.mono()).FontSize(8.5).TextColor(k.Muted).SingleLine().Width(cols[0] - 32)
			})
		})
		value(strconv.Itoa(r.Stats.Count), cols[1], 10, 400, k.Muted, 11.5)
		value(p1FormatDuration(r.Stats.P50), cols[2], 11, 400, k.Muted, 10.5)
		value(p1FormatDuration(r.Stats.P95), cols[3], 11, 600, k.Ink, 10.5)
		value(p1FormatDuration(r.Stats.P98), cols[4], 12, 700, k.SealText, 9.5)
		value(p1FormatDuration(r.Stats.Max), cols[5], 10, 400, k.Muted, 11.5)
	})
	if !last {
		ui.Box(c).Width(cols[0]+cols[1]+cols[2]+cols[3]+cols[4]+cols[5]).Height(1).Background(k.Hair2).Margin(-1, 0, 0, 0)
	}
}

// p1MetricsFilters is .metrics-filters: the range chips, then the two selects.
func (s *Store) p1MetricsFilters(c *ui.Context, k Ink, m *p1Metrics, w float32, wsIDs, wsNames, types []string) {
	ui.Row(c).Width(w).Height(24).Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Row(c).Gap(4).Children(func() {
			for _, r := range []string{"1h", "24h", "all"} {
				label := "ALL"
				if r != "all" {
					label = "LAST " + Caps(r)
				}
				// .metrics-seg .cr-chip.amber's edge is --line, which the ink theme's
				// rule already is: the chosen range looks like the others.
				line := k.Rule
				ui.Box(c).Height(18).Padding(0, 6).Radius(k.R(4)).Background(k.Paper2).Border(1, line).Justify(ui.Center).
					Label(label).OnClick(func() {
					if m.rng != r {
						m.rng = r
						m.refresh()
					}
				}).Children(func() {
					ui.Text(c, label).Font(k.mono()).FontSize(8.5).LetterSpacing(k.track(.51)).TextColor(k.Ink).NoWrap().Padding(0, 0, 1, 0)
				})
			}
		})
		wsLabels := append([]string{"All workspaces"}, wsNames...)
		wsValues := append([]string{"all"}, wsIDs...)
		typeLabels := []string{"All types"}
		for _, t := range types {
			typeLabels = append(typeLabels, eventMeta(t).Label+" ("+t+")")
		}
		typeValues := append([]string{"all"}, types...)
		p1MetricsSelect(c, k, "metrics-workspace", "Workspace", w, &m.ws, wsValues, wsLabels)
		p1MetricsSelect(c, k, "metrics-type", "Event type", w, &m.typ, typeValues, typeLabels)
	})
}

// p1MetricsSelect is .dm-cwd-select: the browser's select in mono 11, a 1px
// line on the card, 3/6 in, as wide as its longest option (at most 45%).
func p1MetricsSelect(c *ui.Context, k Ink, key, label string, w float32, value *string, values, labels []string) {
	shown := labels[0]
	for i, v := range values {
		if v == *value {
			shown = labels[i]
		}
	}
	widest := float32(0)
	for _, l := range labels {
		lw, _ := c.MeasureText(0, ui.Span{Text: l, Font: k.mono(), Size: 11})
		widest = max(widest, lw)
	}
	sw := min(widest+30.6, w*.45)
	picked := shown
	sel := ui.SelectBase(c.Key(key), &picked)
	sel.Trigger.Width(sw).Height(24).Padding(0, 4, 0, 6).Gap(4).AlignItems(ui.Center).Background(k.Card).Border(1, k.Rule).
		Label(label).Children(func() {
		ui.Text(c, shown).Font(k.mono()).FontSize(11).TextColor(k.Ink).SingleLine().Grow(1).MinWidth(0)
		p1Chevron(c, k)
	})
	if sel.Trigger.Changed() {
		for i, l := range labels {
			if l == picked {
				*value = values[i]
			}
		}
	}
	sel.Popup(func(panel ui.Element) {
		panel.Padding(2).Background(k.Card).Border(1, k.Rule)
		for _, l := range labels {
			item := sel.Item(l).Padding(4, 8)
			if item.Highlighted() {
				item.Background(k.GoldSoft)
			}
			item.Children(func() {
				ui.Text(c, l).Font(k.mono()).FontSize(11).TextColor(k.Ink).NoWrap()
			})
		}
	})
}

// p1Timeline is .metrics-timeline: a day head where the day changes, a row per event.
func p1Timeline(c *ui.Context, k Ink, w, h float32, events []source.MetricEvent) {
	iw := w - 2
	ui.Box(c).Width(w).Height(h).Padding(1).Clip().Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		if len(events) == 0 {
			p1EmptyRowAt(c, k, w)
			return
		}
		ui.Scroll(c).Width(iw).Height(h - 2).Children(func() {
			ui.Column(c).Width(iw).Children(func() {
				day := ""
				for i, e := range events {
					if d := p1DayLabel(e.Timestamp); i == 0 || d != day {
						day = d
						ui.Box(c).Width(iw).Height(p1DayH).Padding(3, 10, 0, 10).Background(k.Paper3).InsetShadow(0, -1, 0, 0, k.Hair2).Children(func() {
							ui.Text(c, k.caps(d)).Label(d).Font(k.mono()).FontSize(7.5).LetterSpacing(k.track(.6)).TextColor(k.InkSoft).NoWrap()
						})
					}
					p1EventRow(c, k, iw, e)
				}
			})
		})
	})
}

func p1EventRow(c *ui.Context, k Ink, w float32, e source.MetricEvent) {
	meta := eventMeta(e.Type)
	var details *string
	if e.Details != "" {
		details = &e.Details
	}
	ui.Row(c).Width(w).Height(p1EventH).Padding(5, 10, 6, 10).Gap(8).AlignItems(ui.Center).InsetShadow(0, -1, 0, 0, k.Hair2).
		Label(e.EntityName + " " + meta.Verb).Children(func() {
		ui.Text(c, p1TimeLabel(e.Timestamp)).Font(k.mono()).FontSize(10).LineHeight(1.3).TextColor(k.Muted).Wrap().Width(44)
		k.CrGlyph(c, meta.Icon, p1KindInk(k, e.Type), 12)
		spans := []ui.Span{{Text: e.EntityName, Font: k.mono(), Size: 11, Weight: 600, Color: k.Ink}, {Text: " " + meta.Verb, Font: k.mono(), Size: 11, Color: k.InkSoft}}
		if d := eventDetail(e.Type, details); d != nil && *d != "" {
			spans = append(spans, ui.Span{Text: " · " + *d, Font: k.mono(), Size: 11, Color: k.Muted})
		}
		ui.RichText(c, spans...).SingleLine().Grow(1).MinWidth(0)
		ui.Box(c).MaxWidth(w * .3).Children(func() {
			ui.Text(c, k.caps(e.WorkspaceName)).Label(e.WorkspaceName).Font(k.mono()).FontSize(7).LetterSpacing(k.track(.28)).TextColor(k.Muted).SingleLine()
		})
	})
}

// p1P98 tints a P98 cell: the column is amber head to foot, between two hairlines.
func p1P98(cell ui.Element, k Ink) {
	cell.Background(k.GoldSoft).InsetShadow(1, 0, 0, 0, k.Hair2).InsetShadow(-1, 0, 0, 0, k.Hair2)
}

// p1EmptyRow is the empty timeline's line: 10 in at its top, 16 tall, its words on one line.
const p1EmptyRow float32 = 10 + 16

// p1EmptyRowAt is "No events in this range." in an empty timeline, inside its height.
func p1EmptyRowAt(c *ui.Context, k Ink, w float32) {
	ui.Box(c).Width(w-2).Height(p1EmptyRow).Padding(10, 10, 0, 10).Children(func() {
		ui.Text(c, "No events in this range.").Font(k.mono()).FontSize(11).LineHeight(16.0 / 11).TextColor(k.Muted).NoWrap()
	})
}
