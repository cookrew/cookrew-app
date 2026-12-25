package app

import (
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// A SANDBOX OF THE ACCOUNT, FROM A PHONE THAT NEVER PAIRED WITH IT (owner 2026-12-19: Sandbox 1
// said "…" then "Not answering yet." on the phone; it takes only sealed connections, and the phone
// held no code for it). Signed in, the phone dials it sealed with its own device key (device mode,
// the TS terminus of fake-mac.mjs letting in the device the relay names) and reads it: no code, no
// door, no pairing.
func TestConsoleReadsASandboxSealedByItsOwnKey(t *testing.T) {
	fleet := map[string]any{"machine": map[string]any{"name": "Sandbox 1"}, "workspaces": []any{
		map[string]any{"id": "w1", "name": "anvztor", "agents": []any{}}}}
	sbx, id := consoletest.StartSandbox(t, map[string]any{"machineId": flowMac, "grant": "the-pass",
		"fleet": fleet, "gauges": map[string]any{"cpuPercent": 3}, "sealedOnly": true})
	reg := consoletest.NewRegistry(t)
	reg.Macs[id] = sbx
	reg.Desktops = []map[string]any{{"id": id, "name": "Sandbox 1", "online": true, "appVersion": "0.8.135", "profile": map[string]any{"os": "linux"},
		"sandbox": map[string]any{"by": flowMac, "at": 1, "hostedBy": map[string]any{"account": "cookrew-cloud", "orderId": "o-1"}}}}
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}

	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the gate", func() bool { return p.tt.HasText("Use the account password") })
	p.click(t, "Use the account password")
	p.until(t, "the grant trip", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))

	// Read sealed, and gone into by itself (no Devices level, owner 2026-12-19).
	p.until(t, "Sandbox 1 read sealed", func() bool {
		ms := p.app.C.Devices.Get().Machines
		v, _ := p.app.C.Runtime.State()
		return len(ms) == 1 && ms[0].Standing == "live" && (v.Kind == "machine" || v.Kind == "entering")
	})
	if console.HoldsCode(kept, id) {
		t.Fatal("a code was filed for the sandbox: nothing is paired")
	}
	if !p.app.C.Relay.SealedWith(id) {
		t.Fatal("the sandbox was not read over its sealed session")
	}
	reg.Mu.Lock()
	defer reg.Mu.Unlock()
	for _, route := range reg.Relayed {
		if route == "api/fleet" || route == "api/pair" || route == "api/pair/begin" {
			t.Fatalf("%s went to the sandbox in the clear", route)
		}
	}
	shotConsole(t, p, "sandbox-sealed-live")
}
