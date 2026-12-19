package app

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// A MAC THAT TAKES ONLY SEALED CONNECTIONS, FROM A CONSOLE NOT PAIRED WITH IT
// (owner 2026-12-08: every Mac does, and the phone app could not pair at all).
// Signed in and through the gate, its tile says one line, the banner over the
// machines says what to do with a Pair this device button, the button opens
// the pair page in the app with a way back, and the connect code a pairing
// hands over is filed for the Mac, whose fleet is then read sealed (the TS
// sealed terminus, parity/oracle/fake-mac.mjs).
func TestConsolePairsASealedOnlyMac(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(i*5 + 3)
	}
	connect := base64.RawURLEncoding.EncodeToString(code)
	fleet := map[string]any{"machine": map[string]any{"id": flowMac, "name": "Studio"}, "workspaces": []any{
		map[string]any{"id": "w1", "name": "Cookrew", "agents": []any{}}}}
	mac := consoletest.StartMac(t, map[string]any{"code": connect, "machineId": flowMac, "grant": "the-pass",
		"fleet": fleet, "gauges": map[string]any{"cpuPercent": 12}, "sealedOnly": true})
	reg := consoletest.NewRegistry(t)
	reg.Macs[flowMac] = mac
	reg.Desktops = []map[string]any{{"id": flowMac, "name": "Studio", "online": true, "appVersion": "0.6.9", "profile": map[string]any{"os": "darwin"}}}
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

	banner := "Pair this device with Studio: on it, open New device → A phone, then type the code it shows on the pair page."
	// No machine to go into but one asking to pair: the card says so (no Devices level, owner 2026-12-19).
	p.until(t, "Studio asks to pair", func() bool {
		return p.tt.HasText(banner) && p.tt.HasText("Pair this device")
	})
	for _, gone := range []string{"takes only sealed", "could not reach it sealed"} {
		for _, said := range p.tt.Texts() {
			if strings.Contains(strings.ToLower(said), gone) {
				t.Fatalf("the page says what happened, not what to do: %q", said)
			}
		}
	}
	shotConsole(t, p, "sealed-pair-devices")

	// Pair this device: the pair page, in the app, with the way back.
	p.click(t, "Pair this device")
	p.until(t, "the pair page", func() bool { return p.tt.HasText(p5PageLead) && p.tt.HasText("‹ Back") })
	shotConsole(t, p, "sealed-pair-page")
	p.click(t, "‹ Back")
	p.until(t, "back on the card", func() bool { return p.tt.HasText(banner) && !p.app.Pairing })

	// The pairing's end: its address carries the connect code, which is filed for Studio and opens it sealed.
	if !console.TakeHandedCode("#code="+connect, console.ParseRoute("/d/"+flowMac, ""), pending) {
		t.Fatal("the handed code was not taken")
	}
	p.app.C.Devices.Refresh()
	// Read sealed, Studio is gone into by itself.
	p.until(t, "Studio read sealed", func() bool {
		ms := p.app.C.Devices.Get().Machines
		v, _ := p.app.C.Runtime.State()
		return len(ms) == 1 && ms[0].Standing == "live" && (v.Kind == "machine" || v.Kind == "entering")
	})
	if !console.HoldsCode(kept, flowMac) {
		t.Fatal("the code was not filed for Studio")
	}
	if p.tt.HasText(banner) {
		t.Fatalf("still asks to pair: %q", p.tt.Texts())
	}
	shotConsole(t, p, "sealed-pair-live")
}

// shotConsole writes the page as drawn to COOKREW_SHOT_DIR, when it is set (the proof of a change).
func shotConsole(t *testing.T, p *consolePage, name string) {
	dir := os.Getenv("COOKREW_SHOT_DIR")
	if dir == "" {
		return
	}
	writePNG(t, filepath.Join(dir, name+".png"), ui.Render(p.app.View, 1180, 760, 1))
}
