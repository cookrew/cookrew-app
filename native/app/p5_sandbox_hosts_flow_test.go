package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p5SandboxSource is a desktop that is a sandbox host itself and can call another
// machine: AccountMachines, sandbox:list/create/destroy and zoom-fleet:call.
type p5SandboxSource struct {
	source.Source
	mu        sync.Mutex
	machines  []p5SandboxMachine
	local     string
	created   []map[string]any
	destroyed []string
	calls     []string
	other     map[string]source.MachineAnswer
}

func (f *p5SandboxSource) AccountMachines(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, _ := json.Marshal(map[string]any{"ok": true, "machines": f.machines})
	return raw, nil
}

func (f *p5SandboxSource) SandboxList(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.RawMessage(f.local), nil
}

func (f *p5SandboxSource) SandboxCreate(_ context.Context, input map[string]any) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = append(f.created, input)
	return json.RawMessage(`{"ok":true,"value":{"sandboxId":"isb-new","name":"Sandbox"}}`), nil
}

func (f *p5SandboxSource) SandboxDestroy(_ context.Context, id string) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.destroyed = append(f.destroyed, id)
	return json.RawMessage(`{"ok":true,"value":{"removedDevice":true}}`), nil
}

func (f *p5SandboxSource) CallMachine(_ context.Context, id, method, route string, body map[string]any) source.MachineAnswer {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := id + " " + method + " " + route
	if body != nil {
		raw, _ := json.Marshal(body)
		key += " " + string(raw)
	}
	f.calls = append(f.calls, key)
	answer, ok := f.other[id+" "+method+" "+route]
	if !ok {
		return source.MachineAnswer{Status: 404, Body: json.RawMessage(`{"error":"not a sandbox host"}`)}
	}
	return answer
}

// TestP5SandboxHostsFlow drives the hosts as the renderer's module does: this
// computer over sandbox:*, the other machine over api/sandboxes (A8,
// FEATURE-GAPS.md).
func TestP5SandboxHostsFlow(t *testing.T) {
	f := &p5SandboxSource{
		machines: []p5SandboxMachine{
			{ID: "here", Name: "Solis-Core", Online: true, Current: true},
			{ID: "mac", Name: "MacBook", Online: true},
			{ID: "old", Name: "Old Mac", Online: false},
			{ID: "sb", Name: "Sandbox 1", Online: true, Sandbox: true},
		},
		local: `{"ok":true,"value":[{"sandboxId":"isb-1","name":"Sandbox 1","startedAt":1,"endAt":2,"step":"ready","deviceId":"d1"}]}`,
		other: map[string]source.MachineAnswer{
			"mac GET api/sandboxes":                {Status: 200, Body: json.RawMessage(`{"ok":true,"sandboxes":[{"sandboxId":"isb-9","name":"Sandbox 9","step":"ready"}]}`)},
			"mac POST api/sandboxes":               {Status: 201, Body: json.RawMessage(`{"ok":true,"value":{"sandboxId":"isb-10","name":"Sandbox"}}`)},
			"mac POST api/sandboxes/isb-9/destroy": {Status: 200, Body: json.RawMessage(`{"ok":true,"value":{"removedDevice":true}}`)},
		},
	}
	s := &Store{src: f, Skin: "ink"}
	hosts := p5ReadSandboxHosts(context.Background(), s.p5SandboxHostsAPI(), "", nil)
	if len(hosts) != 2 {
		t.Fatalf("hosts: %+v", hosts)
	}
	here, mac := hosts[0], hosts[1]
	if !here.Local || here.MachineID != "here" || here.Name != "Solis-Core" || len(here.Rows) != 1 || here.Rows[0].SandboxID != "isb-1" {
		t.Fatalf("this computer: %+v", here)
	}
	if mac.Local || mac.MachineID != "mac" || mac.Name != "MacBook" || len(mac.Rows) != 1 || mac.Rows[0].SandboxID != "isb-9" {
		t.Fatalf("the other machine: %+v", mac)
	}
	// An offline machine and a sandbox device are never asked.
	for _, call := range f.calls {
		if call[:3] == "old" || call[:2] == "sb" {
			t.Fatalf("asked a machine that makes none: %q", call)
		}
	}

	// A new sandbox here, with the first task trimmed; on the other machine, and taken away there.
	if why := p5CreateOn(context.Background(), s.p5SandboxHostsAPI(), here, "  run the tests "); why != "" {
		t.Fatalf("create here: %q", why)
	}
	if len(f.created) != 1 || f.created[0]["firstTask"] != "run the tests" {
		t.Fatalf("create here asked: %+v", f.created)
	}
	if why := p5CreateOn(context.Background(), s.p5SandboxHostsAPI(), mac, ""); why != "" {
		t.Fatalf("create there: %q", why)
	}
	if why := p5DestroyOn(context.Background(), s.p5SandboxHostsAPI(), mac, "isb-9"); why != "" {
		t.Fatalf("destroy there: %q", why)
	}
	if why := p5DestroyOn(context.Background(), s.p5SandboxHostsAPI(), here, "isb-1"); why != "" {
		t.Fatalf("destroy here: %q", why)
	}
	if len(f.destroyed) != 1 || f.destroyed[0] != "isb-1" {
		t.Fatalf("destroy here asked: %+v", f.destroyed)
	}
	last := f.calls[len(f.calls)-1]
	if last != "mac POST api/sandboxes/isb-9/destroy" {
		t.Fatalf("destroy there asked: %q", last)
	}

	// The bridge saying null is this computer making none: it is not shown at all.
	f.local = "null"
	hosts = p5ReadSandboxHosts(context.Background(), s.p5SandboxHostsAPI(), "This computer", nil)
	if len(hosts) != 1 || hosts[0].MachineID != "mac" {
		t.Fatalf("no sandboxes here: %+v", hosts)
	}

	// A host that answers 502 is one, with its words; a machine asked again alone is only that one.
	f.local = `{"ok":false,"why":"E2B is down"}`
	f.other["mac GET api/sandboxes"] = source.MachineAnswer{Status: 502, Body: json.RawMessage(`{"ok":false,"why":"E2B is down"}`)}
	only := map[string]bool{"mac": true}
	hosts = p5ReadSandboxHosts(context.Background(), s.p5SandboxHostsAPI(), "This computer", only)
	if len(hosts) != 2 || hosts[0].Problem != "E2B is down" || hosts[1].Problem != "E2B is down" {
		t.Fatalf("a host that could not list: %+v", hosts)
	}
}
