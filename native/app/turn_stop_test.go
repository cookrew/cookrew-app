package app

import (
	"slices"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// stopAnswersLate is a machine that does not answer a Stop in time.
const stopAnswersLate = source.StopAnswer("late")

// THE PERSON STOPS THEIR OWN RUNNING AGENT FROM ITS BLOCK, on every kind of machine, and is told
// what became of it: only a stop that was seen is said as one.
func TestStopOnARunningAgentSaysWhatBecameOfIt(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		src := accountSourceOf(t, sw.s)
		agent := chatAgentNamed(t, sw.s, "Reviewer")
		for _, tc := range []struct {
			answer source.StopAnswer
			said   string
		}{
			{source.StillRunning, "Reviewer: " + roomStillRunning},
			{source.StopUnknown, "stop sent · could not see whether it stopped"},
			{source.NotRunning, "nothing was running to stop"},
			{stopAnswersLate, "stop sent · could not see whether it stopped"},
			{source.Stopped, "stopped"},
		} {
			src.mu.Lock()
			src.stops, src.stopSays = nil, tc.answer
			src.mu.Unlock()
			sw.settle()
			if err := sw.tt.Click("Stop Reviewer"); err != nil {
				t.Fatalf("no Stop to press: %v\n%q", err, sw.tt.Texts())
			}
			shot(t, sw.tt, "stop-"+sw.kind+"-"+string(tc.answer)+".png")
			said := func() bool {
				if sw.s.pr.toast != nil && sw.s.pr.toast.words == tc.said {
					return true
				}
				return sw.s.pr.err == tc.said
			}
			for end := time.Now().Add(5 * time.Second); !said() && time.Now().Before(end); {
				time.Sleep(5 * time.Millisecond)
				sw.settle()
			}
			if !said() {
				t.Fatalf("%s: not said: toast %+v, error %q", tc.answer, sw.s.pr.toast, sw.s.pr.err)
			}
			src.mu.Lock()
			stops := slices.Clone(src.stops)
			src.mu.Unlock()
			if !slices.Equal(stops, []string{agent.ID}) {
				t.Fatalf("%s: sent for %v", tc.answer, stops)
			}
			sw.s.pr.toast, sw.s.pr.err = nil, ""
		}
	})
}

// accountSourceOf is the fixture under a world's store, whichever way it is wrapped.
func accountSourceOf(t *testing.T, s *Store) *accountSource {
	t.Helper()
	switch src := s.src.(type) {
	case *accountSource:
		return src
	case remoteLike:
		return src.accountSource
	}
	t.Fatalf("no fixture under %T", s.src)
	return nil
}
