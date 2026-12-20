package app

import (
	"context"
	"encoding/json"
	"testing"
)

// failedClouds answers two failed sandbox orders, as the owner's phone had (12-20).
type failedClouds struct{ ended []string }

func (failedClouds) SandboxProviders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[]}`), nil
}
func (f *failedClouds) SandboxOrders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[
		{"id":"o1","name":"Sandbox 1","state":"failed","deviceId":null,"error":"The sandbox could not finish setting up."},
		{"id":"o2","name":"Sandbox 1","state":"failed","deviceId":null,"error":"The sandbox could not finish setting up."}]}`), nil
}
func (failedClouds) SandboxOrder(context.Context, string, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":false,"why":"no"}`), nil
}
func (f *failedClouds) SandboxEnd(_ context.Context, id string) (json.RawMessage, error) {
	f.ended = append(f.ended, id)
	return json.RawMessage(`{"ok":true,"value":null}`), nil
}

// keptMap is a host's lasting storage in a test.
type keptMap map[string]string

func (m keptMap) Get(k string) (string, bool) { v, ok := m[k]; return v, ok }
func (m keptMap) Set(k, v string) error       { m[k] = v; return nil }

// A failed sandbox's Dismiss in the phone's dock takes its row away, and it
// stays away in the next store (a relaunch, the phone entering the machine again).
func TestDockDismissesFailedSandboxes(t *testing.T) {
	withDock(t)
	kept := keptMap{}
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	s.Clouds, s.Kept = &failedClouds{}, kept
	p, _ := s.sandboxes()
	p.watching = true
	s.refreshSandboxes(p)
	r.settle()
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if _, pending, _ := s.deviceExtras(); len(pending) != 2 {
		t.Fatalf("pending = %d, want the two failed orders", len(pending))
	}
	for i := 0; i < 2; i++ {
		if _, ok := tt.Find("Dismiss"); !ok {
			t.Fatalf("no Dismiss on the dock (round %d)", i)
		}
		if err := tt.Click("Dismiss"); err != nil {
			t.Fatal(err)
		}
		r.settle()
	}
	if _, pending, _ := s.deviceExtras(); len(pending) != 0 {
		t.Fatalf("after two Dismiss presses %d failed rows remain", len(pending))
	}
	// The next store, with the same storage, reads both orders again and shows neither.
	next := &Store{Clouds: &failedClouds{}, Kept: kept}
	np, _ := next.sandboxes()
	next.setOrders(np, []sandboxOrder{{ID: "o1", State: "failed"}, {ID: "o2", State: "failed"}, {ID: "o3", State: "failed"}})
	if got := pendingSandboxes(np.orders, np.dismissed, nil); len(got) != 1 || got[0].ID != "o3" {
		t.Fatalf("next store shows %+v, want only the new o3", got)
	}
	// Ids the registry no longer lists are forgotten.
	next.setOrders(np, []sandboxOrder{{ID: "o2", State: "failed"}})
	if v, _ := kept.Get(dismissedKey); v != `["o2"]` {
		t.Fatalf("kept = %s, want only o2", v)
	}
}
