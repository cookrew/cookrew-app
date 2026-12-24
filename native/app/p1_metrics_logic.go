package app

import (
	"math"
	"slices"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// event-log.ts's panel half (P1): METRIC_ORDER, latencyRows over shared/stats.ts
// · latencyStats, and formatDuration. shared/stats.ts still runs in the daemon; no
// test compares the two.

// p1MetricOrder is METRIC_ORDER: the buckets in display order.
var p1MetricOrder = []struct{ Key, Label string }{
	{"spawned", "Agents spawned"},
	{"cards", "Cards created"},
	{"forks", "Forks"},
	{"switches", "Switches"},
	{"removed", "Removed"},
}

// p1LatencyStats is shared/stats.ts · LatencyStats.
type p1LatencyStats struct {
	Count              int
	P50, P95, P98, Max float64
}

// p1LatencyRow is event-log.ts · LatencyRow.
type p1LatencyRow struct {
	Type, Label string
	Stats       p1LatencyStats
}

// p1Timed is isTimed: a finite, non-negative duration.
func p1Timed(e source.MetricEvent) bool {
	return e.DurationMS != nil && !math.IsNaN(*e.DurationMS) && !math.IsInf(*e.DurationMS, 0) && *e.DurationMS >= 0
}

func p1Stats(values []float64) p1LatencyStats {
	sorted := slices.Clone(values)
	slices.Sort(sorted)
	last := len(sorted) - 1
	pct := func(p float64) float64 {
		rank := p / 100 * float64(last)
		lo, hi := int(math.Floor(rank)), int(math.Ceil(rank))
		return sorted[lo] + (rank-float64(lo))*(sorted[hi]-sorted[lo])
	}
	return p1LatencyStats{len(sorted), pct(50), pct(95), pct(98), sorted[last]}
}

// p1LatencyRows is latencyRows: per type, worst p95 first, then the type by localeCompare.
func p1LatencyRows(events []source.MetricEvent) []p1LatencyRow {
	var order []string
	by := map[string][]float64{}
	for _, e := range events {
		if !p1Timed(e) {
			continue
		}
		if _, ok := by[e.Type]; !ok {
			order = append(order, e.Type)
		}
		by[e.Type] = append(by[e.Type], *e.DurationMS)
	}
	rows := make([]p1LatencyRow, 0, len(order))
	for _, t := range order {
		rows = append(rows, p1LatencyRow{t, eventMeta(t).Label, p1Stats(by[t])})
	}
	slices.SortStableFunc(rows, func(a, b p1LatencyRow) int {
		if d := b.Stats.P95 - a.Stats.P95; d != 0 {
			if d > 0 {
				return 1
			}
			return -1
		}
		return localeCompare(a.Type, b.Type)
	})
	return rows
}

// p1FormatDuration is formatDuration: ms under a second, one decimal under a
// minute, then m/s with the rounded-up second carried.
func p1FormatDuration(ms float64) string {
	if math.IsNaN(ms) || math.IsInf(ms, 0) || ms < 0 {
		return "—"
	}
	if ms < 1000 {
		return jsToFixed(jsRound(ms), 0) + "ms"
	}
	if ms < 60_000 {
		return jsToFixed(ms/1000, 1) + "s"
	}
	mins := math.Floor(ms / 60_000)
	secs := jsRound(math.Mod(ms, 60_000) / 1000)
	if secs == 60 {
		return jsToFixed(mins+1, 0) + "m 0s"
	}
	return jsToFixed(mins, 0) + "m " + jsToFixed(secs, 0) + "s"
}

// p1MetricCounts tallies events into their metric buckets (MetricsPanel.tsx · counts).
func p1MetricCounts(events []source.MetricEvent) map[string]int {
	tally := map[string]int{}
	for _, e := range events {
		if m := eventMeta(e.Type).Metric; m != nil {
			tally[*m]++
		}
	}
	return tally
}
