package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"
)

// fakePhoneEar is a phone's recognizer: it records its calls and keeps the hearing's callback.
type fakePhoneEar struct {
	mu    sync.Mutex
	calls []string
	heard func(json.RawMessage)
}

func (f *fakePhoneEar) Available(context.Context) (bool, error) { return true, nil }
func (f *fakePhoneEar) Start(_ context.Context, heard func(json.RawMessage)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls, f.heard = append(f.calls, "start"), heard
	return nil
}
func (f *fakePhoneEar) Stop(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "stop")
	return nil
}
func (f *fakePhoneEar) said() ([]string, func(json.RawMessage)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...), f.heard
}

// On a phone the mic hears on the phone itself (native/speech), though its source (the Mac over
// the relay) has no ear: 🎤 stands in the box, a tap opens the phone's recognizer, its partial
// words show under the box and its final words land in the draft, to go as typed words do; a
// second tap closes it.
func TestPhoneEarDictates(t *testing.T) {
	s, tt := phoneCrew(t, StopAgents)
	ear := &fakePhoneEar{}
	s.PhoneEar = ear
	updates := make(chan func(), 64)
	s.update = func(fn func()) { updates <- fn }
	pump := func(what string, ready func() bool) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second * testSlow); !ready(); {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(10 * time.Millisecond):
			}
			tt.Frame()
			if time.Now().After(deadline) {
				t.Fatalf("waiting for %s: %q", what, tt.Texts())
			}
		}
	}
	s.pr.open = true
	tt.Frame()
	if err := tt.Click("Prompt for a new agent"); err != nil {
		t.Fatal(err)
	}
	pump("the phone's ear", func() bool { return s.pr.ear.avail })
	pump("the mic", func() bool { _, ok := tt.Find("Dictate"); return ok })
	if err := tt.Click("Dictate"); err != nil {
		t.Fatal(err)
	}
	var heard func(json.RawMessage)
	pump("the recognizer to start", func() bool {
		calls, h := ear.said()
		heard = h
		return len(calls) == 1 && h != nil
	})
	if !s.listening() {
		t.Fatal("the box is not listening")
	}
	heard(json.RawMessage(`{"kind":"partial","text":"ship"}`))
	pump("the partial words", func() bool { return tt.HasText("… ship") })
	heard(json.RawMessage(`{"kind":"final","text":"ship it"}`))
	pump("the final words", func() bool { return !s.listening() })
	if d := *s.promptDraft(""); d != "ship it" {
		t.Fatalf("dictated %q", d)
	}

	// A second hearing, closed by a second tap: the phone's recognizer is told to stop.
	if err := tt.Click("Dictate"); err != nil {
		t.Fatal(err)
	}
	pump("the second start", func() bool { calls, _ := ear.said(); return len(calls) == 2 })
	if err := tt.Click("Stop dictating"); err != nil {
		t.Fatal(err)
	}
	pump("the stop", func() bool { calls, _ := ear.said(); return len(calls) == 3 && calls[2] == "stop" })
	_, heard = ear.said()
	heard(json.RawMessage(`{"kind":"final","text":"now"}`))
	pump("the words after the draft's", func() bool { return *s.promptDraft("") == "ship it now" })
}
