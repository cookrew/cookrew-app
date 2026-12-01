package app

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

const metricsLimit = 2000

type metricLatency struct {
	event              string
	count              int
	p50, p95, p98, max float64
}

func metricLatencies(events []source.MetricEvent) []metricLatency {
	buckets := make(map[string][]float64)
	for _, event := range events {
		if v := event.DurationMS; v != nil && *v >= 0 && !math.IsInf(*v, 0) {
			buckets[event.Type] = append(buckets[event.Type], *v)
		}
	}
	rows := make([]metricLatency, 0, len(buckets))
	for name, values := range buckets {
		slices.Sort(values)
		percentile := func(p float64) float64 {
			rank := p * float64(len(values)-1)
			lo, hi := int(math.Floor(rank)), int(math.Ceil(rank))
			return values[lo] + (rank-float64(lo))*(values[hi]-values[lo])
		}
		rows = append(rows, metricLatency{name, len(values), percentile(.5), percentile(.95), percentile(.98), values[len(values)-1]})
	}
	slices.SortFunc(rows, func(a, b metricLatency) int {
		if a.p95 > b.p95 {
			return -1
		}
		if a.p95 < b.p95 {
			return 1
		}
		return strings.Compare(a.event, b.event)
	})
	return rows
}

func metricDuration(ms float64) string {
	if ms < 1000 {
		return fmt.Sprintf("%dms", int(math.Round(ms)))
	}
	if ms < 60_000 {
		return fmt.Sprintf("%.1fs", ms/1000)
	}
	secs := int(math.Round(ms / 1000))
	return fmt.Sprintf("%dm %ds", secs/60, secs%60)
}

func (s *Store) openMetrics() {
	src, ok := s.src.(source.Metrics)
	if !ok {
		return
	}
	p := s.openDetails("Activity")
	var events []source.MetricEvent
	var workspace, kind string
	span := 24 * time.Hour
	loading := false
	truncated := false
	refresh := func() {
		loading, p.err = true, ""
		var since int64
		if span > 0 {
			since = time.Now().Add(-span).UnixMilli()
		}
		detailRead(s, p, func(ctx context.Context) ([]source.MetricEvent, error) {
			return src.MetricEvents(ctx, since, metricsLimit+1)
		}, func(result []source.MetricEvent) {
			truncated = len(result) > metricsLimit
			if truncated {
				result = result[len(result)-metricsLimit:]
			}
			events, loading = result, false
		})
	}
	p.body = func(c *ui.Context, k Ink) {
		ui.Row(c).Gap(5).Children(func() {
			for i, label := range []string{"1 hour", "24 hours", "All time"} {
				d := []time.Duration{time.Hour, 24 * time.Hour, 0}[i]
				wallButton(c, k, label, span == d, func() { span = d; refresh() })
			}
			wallButton(c, k, "Refresh", false, refresh)
		})
		ui.Row(c).FillWidth().Gap(6).Children(func() {
			ui.TextInputBase(c.Key("metrics-workspace"), &workspace).Placeholder("Filter by workspace").Label("Filter by workspace").Grow(1).MinWidth(0).Height(30).Padding(0, 6).Border(1, k.Rule).TextColor(k.Ink)
			ui.TextInputBase(c.Key("metrics-type"), &kind).Placeholder("Filter by event type").Label("Filter by event type").Grow(1).MinWidth(0).Height(30).Padding(0, 6).Border(1, k.Rule).TextColor(k.Ink)
		})
		if loading {
			boardLine(c, k, "Reading activity…", "", nil)
			return
		}
		filtered := make([]source.MetricEvent, 0, len(events))
		counts := make(map[string]int)
		for _, event := range events {
			if boardWords(workspace, event.WorkspaceName+" "+event.WorkspaceID) && boardWords(kind, event.Type) {
				filtered = append(filtered, event)
				counts[event.Type]++
			}
		}
		caption := fmt.Sprintf("%d events", len(filtered))
		if truncated {
			caption += " · limited to the newest 2,000 events in this range"
		}
		ui.Text(c, caption).Font(Mono).FontSize(11).TextColor(k.Muted)
		detailScroll(c, func() {
			for _, row := range metricLatencies(filtered) {
				boardLine(c, k, row.event, fmt.Sprintf("%d timed · P50 %s · P95 %s · P98 %s · max %s", row.count, metricDuration(row.p50), metricDuration(row.p95), metricDuration(row.p98), metricDuration(row.max)), nil)
			}
			var types []string
			for kind := range counts {
				types = append(types, kind)
			}
			slices.Sort(types)
			for _, kind := range types {
				ui.Text(c, fmt.Sprintf("%s · %d", kind, counts[kind])).Font(Mono).FontSize(11).TextColor(k.Muted)
			}
			for i := len(filtered) - 1; i >= 0; i-- {
				event := filtered[i]
				stamp := time.UnixMilli(event.Timestamp).Local().Format("Jan 2 15:04")
				boardLine(c, k, strings.TrimSpace(event.Type+" · "+event.EntityName), strings.TrimSpace(stamp+" · "+event.WorkspaceName+" "+event.Details), nil)
			}
		})
	}
	refresh()
}
