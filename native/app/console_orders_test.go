package app

import (
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// TestConsoleOrderStarting: no machine yet, START CLOUD SANDBOX closes the sheet and the card
// says the order is starting until it is there; a failed one says why, with its Dismiss.
func TestConsoleOrderStarting(t *testing.T) {
	reg := consoletest.NewRegistry(t)
	reg.Desktops = []map[string]any{}
	reg.Providers = []map[string]any{{"account": "cookrew-cloud", "deviceId": flowMac, "name": "Cookrew Cloud", "official": true, "online": true,
		"sandboxes": map[string]any{"capacity": 4, "free": 4, "lifetimeMs": 86400000}}}
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return strings.HasPrefix(p.went1(), reg.AuthOrigin+"/authorize") })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	noMachines := "No machines yet. Install Cookrew on a computer and sign in to this account there, or add one here."
	p.until(t, "the empty card", func() bool { return p.tt.HasText(noMachines) })

	p.click(t, "＋ New device")
	p.until(t, "Cookrew Cloud's offer", func() bool { return p.tt.HasText("START CLOUD SANDBOX") })
	p.click(t, "START CLOUD SANDBOX")
	p.until(t, "the order starting", func() bool { return p.app.devices.teams.device == nil && p.tt.HasText("Starting Sandbox 1…") })
	if p.tt.HasText(noMachines) {
		t.Fatalf("the card still says no machines while one starts: %q", p.tt.Texts())
	}

	reg.Mu.Lock()
	reg.Orders[0]["state"], reg.Orders[0]["error"] = "failed", "No free slot on Cookrew Cloud."
	reg.Mu.Unlock()
	p.until(t, "the failure's sentence", func() bool { return p.tt.HasText("Sandbox 1 could not start: No free slot on Cookrew Cloud.") })
	p.click(t, "Dismiss")
	p.until(t, "the card again", func() bool {
		return p.tt.HasText(noMachines) && !p.tt.HasText("Sandbox 1 could not start: No free slot on Cookrew Cloud.")
	})
}
