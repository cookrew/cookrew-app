package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// slowClouds answers an order only when let go, with the answer given.
type slowClouds struct {
	retryClouds
	gate   chan struct{}
	answer string
}

func (f *slowClouds) SandboxOrder(context.Context, string, string) (json.RawMessage, error) {
	<-f.gate
	return json.RawMessage(f.answer), nil
}

func slowCloudStore(t *testing.T, answer string) (*Store, *slowClouds, chan func()) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	updates := make(chan func(), 16)
	clouds := &slowClouds{gate: make(chan struct{}), answer: answer}
	s := &Store{ctx: ctx, update: func(fn func()) { updates <- fn }, Clouds: clouds}
	return s, clouds, updates
}

// Owner 12-20 (UIUX先动): a sandbox ordered says Starting from the press, before the registry
// answers; the registry's own row then takes its place.
func TestSandboxOrderStartsAtThePress(t *testing.T) {
	s, clouds, updates := slowCloudStore(t, `{"ok":true,"value":{"id":"o9","name":"Sandbox 1","state":"queued","deviceId":null}}`)
	p, _ := s.sandboxes()
	made := false
	s.orderSandbox(p, "prov-1", "task", func() { made = true }, nil)
	if !made || len(p.orders) != 1 || p.orders[0].ID != aheadOrderID {
		t.Fatalf("made %v orders %+v, want the Starting row at the press", made, p.orders)
	}
	if o, ok := consoleStarting(p.orders); !ok || consoleOrderSay(o) != "Starting Cloud sandbox…" {
		t.Fatalf("the row says %q", consoleOrderSay(o))
	}
	close(clouds.gate)
	(<-updates)()
	if len(p.orders) != 1 || p.orders[0].ID != "o9" {
		t.Fatalf("orders %+v after the answer, want only the registry's", p.orders)
	}
}

// A refused order takes its Starting row away and says so.
func TestSandboxOrderRefusedRollsBack(t *testing.T) {
	s, clouds, updates := slowCloudStore(t, `{"ok":false,"why":"No free slot."}`)
	p, _ := s.sandboxes()
	refused := false
	s.orderSandbox(p, "prov-1", "task", func() {}, func() { refused = true })
	close(clouds.gate)
	(<-updates)()
	if !refused || len(p.orders) != 0 || p.problem != "No free slot." {
		t.Fatalf("refused %v orders %+v problem %q", refused, p.orders, p.problem)
	}
}
