package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// startingClouds answers one sandbox on its way, and counts the ends sent.
type startingClouds struct{ ended []string }

func (startingClouds) SandboxProviders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[]}`), nil
}
func (f *startingClouds) SandboxOrders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[{"id":"o1","name":"Sandbox 1","state":"starting","deviceId":null,"provider":{"account":"cookrew","deviceId":"prov-1"}}]}`), nil
}
func (startingClouds) SandboxOrder(context.Context, string, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":false,"why":"no"}`), nil
}
func (f *startingClouds) SandboxEnd(_ context.Context, id string) (json.RawMessage, error) {
	f.ended = append(f.ended, id)
	return json.RawMessage(`{"ok":true,"value":{"id":"o1","name":"Sandbox 1","state":"ending","deviceId":null,"provider":{"account":"cookrew","deviceId":"prov-1"}}}`), nil
}

// Remove asks once, saying the sandbox's work cannot be brought back; Cancel
// sends nothing, and only the sheet's own Remove ends the sandbox.
func TestDockRemoveAsksFirst(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	clouds := &startingClouds{}
	s.Clouds = clouds
	p, _ := s.sandboxes()
	p.watching = true
	s.refreshSandboxes(p)
	r.settle()
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	press := func(label string) {
		t.Helper()
		if err := tt.Click(label); err != nil {
			t.Fatal(err)
		}
		r.settle()
	}
	press("Remove")
	if len(clouds.ended) != 0 {
		t.Fatalf("Remove ended the sandbox without asking: %v", clouds.ended)
	}
	if _, ok := tt.Find(sandboxRemoveTitle); !ok {
		t.Fatal("no confirm sheet after Remove")
	}
	if !strings.Contains(sandboxRemoveWarning, "cannot be brought back") {
		t.Fatal("the sheet does not say the work is lost for good")
	}
	press("Cancel")
	if p.confirm != nil || len(clouds.ended) != 0 {
		t.Fatalf("Cancel left the sheet or ended the sandbox: %v", clouds.ended)
	}
	press("Remove")
	press(sandboxRemoveConfirm)
	if len(clouds.ended) != 1 || clouds.ended[0] != "o1" {
		t.Fatalf("ended %v, want o1 once from the sheet", clouds.ended)
	}
}
