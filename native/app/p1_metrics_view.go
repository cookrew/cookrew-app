package app

import (
	"context"
	"slices"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// MetricsPanel.tsx as the ink theme draws it (P1): a .tf-panel 560 across
// (the paper card that lifts, 14 in), its head, the five .metrics-stat tiles,
// the LATENCY table when anything was timed, the range chips and the two
// selects, and the .metrics-timeline under them, filling what is left of
// min(82vh, 760). The log is read again when the range changes and, coalesced,
// whenever an event arrives while it is open (useLiveEvents).

type p1Metrics struct {
	events    []source.MetricEvent
	truncated bool
	loading   bool
	rng       string // 1h, 24h, all
	ws, typ   string // a workspace id or "all"; a type or "all"
	now       time.Time
	again     bool // a refresh is already coming (the 400ms coalescer)
	refresh   func()
}

var p1RangeSpan = map[string]time.Duration{"1h": time.Hour, "24h": 24 * time.Hour, "all": 0}

func (s *Store) openMetrics() {
	src, ok := s.src.(source.Metrics)
	if !ok {
		return
	}
	p := s.openDetails("Activity")
	m := &p1Metrics{rng: "24h", ws: "all", typ: "all"}
	s.metrics = m
	m.refresh = func() {
		m.loading, m.now, p.err = true, time.Now(), ""
		var since int64
		if span := p1RangeSpan[m.rng]; span > 0 {
			since = m.now.Add(-span).UnixMilli()
		}
		detailRead(s, p, func(ctx context.Context) ([]source.MetricEvent, error) {
			return src.MetricEvents(ctx, since, metricsLimit+1)
		}, func(result []source.MetricEvent) {
			// applyLimit: the newest DEFAULT_QUERY_LIMIT, and whether there were more.
			m.truncated = len(result) > metricsLimit
			if m.truncated {
				result = result[len(result)-metricsLimit:]
			}
			m.events, m.loading = result, false
		})
	}
	p.view = func(c *ui.Context, k Ink, w, h float32) { s.p1MetricsPanel(c, k, m, w, h) }
	m.refresh()
}

// metricsHeard is an event arriving: an open panel reads the log again, once per 400ms.
func (s *Store) metricsHeard() {
	m := s.metrics
	if m == nil || s.inspector == nil || s.inspector.view == nil || m.again {
		return
	}
	m.again = true
	up := s.update
	time.AfterFunc(400*time.Millisecond, func() {
		up(func() {
			m.again = false
			if s.metrics == m && s.inspector != nil {
				m.refresh()
			}
		})
	})
}

func (s *Store) p1MetricsPanel(c *ui.Context, k Ink, m *p1Metrics, w, h float32) {
	closeIt := s.closeDetails
	// What the selects pick from is what the range read; the rest follows them.
	var wsIDs, wsNames, types []string
	seenWs, seenType := map[string]bool{}, map[string]bool{}
	for _, e := range m.events {
		if !seenWs[e.WorkspaceID] {
			seenWs[e.WorkspaceID] = true
			wsIDs, wsNames = append(wsIDs, e.WorkspaceID), append(wsNames, e.WorkspaceName)
		}
		if !seenType[e.Type] {
			seenType[e.Type] = true
			types = append(types, e.Type)
		}
	}
	slices.Sort(types) // [...new Set(types)].sort()
	events := make([]source.MetricEvent, 0, len(m.events))
	for _, e := range m.events {
		if (m.ws == "all" || e.WorkspaceID == m.ws) && (m.typ == "all" || e.Type == m.typ) {
			events = append(events, e)
		}
	}
	counts := p1MetricCounts(events)
	latency := p1LatencyRows(events)

	pw := min(float32(560), w-32)
	inner := pw - 30 // 14 in and the 1px line, both sides
	ph := min(h*0.82, 760)
	latH := float32(0)
	if len(latency) > 0 {
		latH = min(p1LatencyHeight(len(latency)), h*0.34)
	}
	fixed := 30 + 10 + 50 + 10 + 24 + 10 + float32(30)
	if latH > 0 {
		fixed += latH + 10
	}
	if m.truncated {
		fixed += 40
	}
	timelineH := min(p1TimelineHeight(events), max(100, ph-fixed))
	ph = min(ph, fixed+timelineH)

	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(120).Background(k.Scrim).OnClick(closeIt).Children(func() {
		activity := ui.Column(c).Width(pw).Height(ph).Padding(15).Gap(10).Background(k.Card).Radius(k.R(12)).InsetShadow(0, 0, 0, 1, k.Hair2).
			Shadow(0, 1, 2, 0, k.shadow(k.ShadowSm)).Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
		k.Panel(activity, "sheet").
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Label("Activity").Children(func() {
			// .tf-head: the search mark, the serif title, the count at the right, ✕.
			ui.Row(c).Width(inner).Height(30).Gap(8).AlignItems(ui.Center).Children(func() {
				k.CrGlyph(c, "search", k.Ink, 14)
				ui.Text(c, "ACTIVITY").Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).NoWrap()
				count := strconv.Itoa(len(events)) + " events"
				if m.truncated {
					count += " (capped)"
				}
				ui.Box(c).Grow(1).Margin(0, 4, 0, 0).AlignItems(ui.End).Children(func() {
					ui.Text(c, count).Font(k.mono()).FontSize(11).TextColor(k.Muted).NoWrap()
				})
				ui.Box(c).Size(30, 30).Radius(k.R(5)).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).
					Label("Close").OnClick(closeIt).Children(func() { k.CrGlyph(c, "close", k.Ink, 12) })
			})
			if m.truncated {
				p1MetricsBanner(c, k, inner, m.rng)
			}
			p1MetricsCounts(c, k, inner, counts)
			if len(latency) > 0 {
				p1LatencyTable(c, k, inner, latH, latency, m.truncated)
			}
			s.p1MetricsFilters(c, k, m, inner, wsIDs, wsNames, types)
			p1Timeline(c, k, inner, timelineH, events)
		})
	})
}

// p1MetricsCounts is .metrics-counts: five tiles across, 6 apart, 50 tall.
func p1MetricsCounts(c *ui.Context, k Ink, w float32, counts map[string]int) {
	tw := (w - 4*6) / 5
	ui.Row(c).Width(w).Height(50).Gap(6).Children(func() {
		for _, mo := range p1MetricOrder {
			ui.Column(c).Width(tw).Height(50).Padding(8, 4).Gap(2).AlignItems(ui.Center).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
				ui.Text(c, strconv.Itoa(counts[mo.Key])).Font(k.mono()).FontSize(16).LineHeight(21.0 / 16).TextColor(k.SealText).NoWrap()
				ui.Text(c, k.caps(mo.Label)).Label(mo.Label).Font(k.mono()).FontSize(6.5).LineHeight(9 / 6.5).LetterSpacing(k.track(.26)).TextColor(k.Muted).NoWrap()
			})
		}
	})
}

// p1MetricsBanner is the .tf-banner over a capped read.
func p1MetricsBanner(c *ui.Context, k Ink, w float32, rng string) {
	tail := " in the selected range"
	if rng == "all" {
		tail = ""
	}
	text := "SHOWING THE NEWEST 2,000 EVENTS — the log holds more than this" + tail +
		". The counts and the LATENCY percentiles below describe this slice, not the full range. Narrow the range to measure a window whole."
	ui.Box(c).Width(w).Padding(6, 10).Background(k.GoldSoft).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		ui.Text(c, text).Font(k.mono()).FontSize(9.5).LineHeight(1.35).TextColor(k.InkSoft).Wrap().Width(w - 20)
	})
}
