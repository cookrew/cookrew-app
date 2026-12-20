package app

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// retryClouds answers one failed order until it is ordered again, then the new order starting.
type retryClouds struct {
	ordered [][2]string // provider, first task
}

func (retryClouds) SandboxProviders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[]}`), nil
}

const retryFailed = `{"id":"o1","name":"Sandbox 1","state":"failed","deviceId":null,"provider":{"account":"cookrew","deviceId":"prov-1"},"firstTask":"fix the build","error":"Could not use Cookrew Cloud models: the registry did not answer in time, and this sentence is long enough that a single line in the dock cut it off before the reason."}`

func (f *retryClouds) SandboxOrders(context.Context) (json.RawMessage, error) {
	if len(f.ordered) == 0 {
		return json.RawMessage(`{"ok":true,"value":[` + retryFailed + `]}`), nil
	}
	return json.RawMessage(`{"ok":true,"value":[{"id":"o2","name":"Sandbox 1","state":"starting","deviceId":null,"provider":{"account":"cookrew","deviceId":"prov-1"}},` + retryFailed + `]}`), nil
}
func (f *retryClouds) SandboxOrder(_ context.Context, provider, task string) (json.RawMessage, error) {
	f.ordered = append(f.ordered, [2]string{provider, task})
	return json.RawMessage(`{"ok":true,"value":{"id":"o2","name":"Sandbox 1","state":"queued","deviceId":null,"provider":{"account":"cookrew","deviceId":"prov-1"}}}`), nil
}
func (retryClouds) SandboxEnd(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":null}`), nil
}

// A failed sandbox's Try again orders it again in one press, from the same
// server with the same first task, and the failed row goes once the new one is in.
func TestDockRetriesFailedSandbox(t *testing.T) {
	withDock(t)
	kept := keptMap{}
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	clouds := &retryClouds{}
	s.Clouds, s.Kept = clouds, kept
	p, _ := s.sandboxes()
	p.watching = true
	s.refreshSandboxes(p)
	r.settle()
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if _, ok := tt.Find("Dismiss"); !ok {
		t.Fatal("a failed order lost its Dismiss")
	}
	if err := tt.Click("Try again"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if len(clouds.ordered) != 1 || clouds.ordered[0] != [2]string{"prov-1", "fix the build"} {
		t.Fatalf("ordered %v, want once from prov-1 with its first task", clouds.ordered)
	}
	_, pending, _ := s.deviceExtras()
	if len(pending) != 1 || pending[0].ID != "o2" {
		t.Fatalf("pending = %+v, want only the new order", pending)
	}
	if v, _ := kept.Get(dismissedKey); !strings.Contains(v, "o1") {
		t.Fatalf("the failed order is not kept dismissed: %q", v)
	}
}

func TestSandboxLeft(t *testing.T) {
	const h = 60 * 60_000.0
	for _, c := range []struct {
		ends, now float64
		want      string
	}{
		{0, 1000, ""},
		{24 * h, 0.5 * h, "23h left"},
		{2 * h, 0, "2h left"},
		{h, 0.25 * h, "45m left"},
		{h, h - 10_000, "1m left"},
		{h, 2 * h, "ending now"},
	} {
		if got := sandboxLeft(c.ends, c.now); got != c.want {
			t.Errorf("sandboxLeft(%v, %v) = %q, want %q", c.ends, c.now, got, c.want)
		}
	}
}
