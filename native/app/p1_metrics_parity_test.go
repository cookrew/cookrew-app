package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p1EventsSource is the P5 desk source with the reference page's event log
// (parity/ref-fixture/p1-events.json, ref-p5-shots.mjs · activity).
type p1EventsSource struct {
	p2DeskSource
	events []source.MetricEvent
}

func (p p1EventsSource) MetricEvents(context.Context, int64, int) ([]source.MetricEvent, error) {
	return p.events, nil
}

func p1Events(t *testing.T) []source.MetricEvent {
	raw, err := os.ReadFile("../parity/ref-fixture/p1-events.json")
	if err != nil {
		t.Fatal(err)
	}
	var in []struct {
		Type, EntityID, EntityName, WorkspaceID, WorkspaceName, Actor, Details string
		Timestamp                                                              int64
		DurationMs                                                             *float64
	}
	json.Unmarshal(raw, &in)
	out := make([]source.MetricEvent, len(in))
	for i, e := range in {
		out[i] = source.MetricEvent{Type: e.Type, EntityID: e.EntityID, EntityName: e.EntityName, WorkspaceID: e.WorkspaceID,
			WorkspaceName: e.WorkspaceName, Actor: e.Actor, Details: e.Details, Timestamp: e.Timestamp, DurationMS: e.DurationMs}
	}
	return out
}

// ⋯ → Activity on the reference's event log, range ALL.
func TestP1ParityActivity(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.src = p1EventsSource{s.src.(p2DeskSource), p1Events(t)}
	settle()
	s.openMetrics()
	s.metrics.rng = "all"
	s.metrics.refresh()
	settle()
	for i := 0; i < 200 && s.metrics.loading; i++ {
		time.Sleep(10 * time.Millisecond)
		settle()
	}
	if len(s.metrics.events) != 13 {
		t.Fatalf("%d events read", len(s.metrics.events))
	}
	p5Shot(t, "activity", s, 1180, 760, image.Rect(300, 58, 880, 702), 4.5, 0.06)
}
