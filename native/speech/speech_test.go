package speech

import (
	"context"
	"encoding/json"
	"testing"
)

// A hearing gets its partial words and its final words; what comes after the final belongs to
// no one, and a new hearing takes the events over.
func TestDeliverEndsAtFinal(t *testing.T) {
	e := New()
	var got []string
	e.heard = func(raw json.RawMessage) { got = append(got, string(raw)) }
	e.deliver([]byte(`{"kind":"partial","text":"ship"}`))
	e.deliver([]byte(`{"kind":"final","text":"ship it"}`))
	e.deliver([]byte(`{"kind":"partial","text":"late"}`))
	if len(got) != 2 || got[1] != `{"kind":"final","text":"ship it"}` {
		t.Fatalf("delivered %q", got)
	}
	var second []string
	e.heard = func(raw json.RawMessage) { second = append(second, string(raw)) }
	e.deliver([]byte(`{"kind":"error","message":"the recognizer stopped"}`))
	e.deliver([]byte(`not json`))
	e.deliver([]byte(`{"kind":"final","text":"after"}`))
	if len(second) != 1 || len(got) != 2 {
		t.Fatalf("second hearing %q, first %q", second, got)
	}
}

// Off a phone there is no ear: no mic, and Start says so and keeps no hearing.
func TestNoEarOffAPhone(t *testing.T) {
	e := New()
	if ok, err := e.Available(context.Background()); ok || err != nil {
		t.Fatalf("available %v %v", ok, err)
	}
	if err := e.Start(context.Background(), func(json.RawMessage) {}); err == nil {
		t.Fatal("started off a phone")
	}
	if e.heard != nil {
		t.Fatal("kept a hearing that never started")
	}
}
