package app

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// risingGauges answers a CPU one lower at each reading, and nothing at the third.
type risingGauges struct {
	source.Source
	reads int
}

func (r *risingGauges) Gauges(context.Context) (json.RawMessage, error) {
	r.reads++
	if r.reads == 3 {
		return nil, fmt.Errorf("not now")
	}
	return json.RawMessage(fmt.Sprintf(`{"at":%d,"cpuPercent":%d}`, r.reads, 100-r.reads)), nil
}

// The dock said CPU 99% for as long as the app ran: the gauges were read once, at launch.
func TestThisMachinesGaugesAreReadAgain(t *testing.T) {
	was := hereEvery
	hereEvery = time.Millisecond
	defer func() { hereEvery = was }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s, src := &Store{}, &risingGauges{}
	var seen []float64
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.runHereGauges(ctx, src, func(f func()) {
			f()
			seen = append(seen, *s.localMachine().Gauges.CPUPercent)
			if len(seen) == 4 {
				cancel()
			}
		})
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the gauges were not read again")
	}
	// The reading that failed left the last one standing.
	if fmt.Sprint(seen) != "[99 98 96 95]" {
		t.Fatalf("CPU read as %v", seen)
	}
}
