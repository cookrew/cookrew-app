package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// TestP4SelectedSandboxParity is console/SelectedSandbox.tsx on dev 0.6.109:
// console.cookrew.dev/?sandbox=<id> selects a sandbox another account shared
// with this one, and the devices page says whose under the gate — against
// parity/ref/p4-sandbox.png, shot by ref-p4.mjs · sandbox from the console's own
// fixture page (ref-fixture/console.html · scene 'sandbox'), which reads the same
// rooms from console-scenes.json.
func TestP4SelectedSandboxParity(t *testing.T) {
	d := p8Load(t)
	rooms := d.Rooms
	if len(rooms) == 0 {
		t.Fatal("no rooms in the fixture")
	}
	id, _ := rooms[0]["deviceId"].(string)
	// The same registry the console scenes stand on, with the account's rooms.
	reg := consoletest.NewRegistry(t)
	reg.Desktops = d.Desktops
	reg.Rooms = rooms
	p := p8ConsoleWith(t, d, reg, console.Route{Kind: "devices", SelectedSandbox: id})
	p.until(t, "the selected sandbox", func() bool { return p.tt.HasText("Clear sandbox selection") && p.tt.HasText("main") })
	// The notice's rect at its frame, in the console's 560-wide column (27230284a): the shadow of .cd-notice is not in it.
	box := image.Rect(330, 65, 850, 127)
	p.tt.Frame()
	got := p.tt.Image()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	writePNG(t, filepath.Join(out, "p4-sandbox-got.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p4-sandbox.png"))
	if err != nil {
		t.Fatalf("no reference (%v); run parity/ref-p4.mjs sandbox", err)
	}
	p4Compare(t, got, "sandbox", "p4-sandbox.png", box, box, 4.5, 0.06)
	_ = ref
}

// p8ConsoleWith is p8Console's walk to the devices level on a registry of one's
// own (the scene's rooms), landing on the route at.
func p8ConsoleWith(t *testing.T, d p8Data, reg *consoletest.Registry, at console.Route) *consolePage {
	t.Helper()
	mac := consoletest.StartMac(t, map[string]any{"code": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gI-", "machineId": d.Studio, "grant": "the-pass", "fleet": d.Fleet})
	reg.Macs[d.Studio] = mac
	reg.Push.Key = "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A"
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the gate", func() bool { return p.tt.HasText("Prove it’s you once to see inside your machines.") })
	p.click(t, "Use the account password")
	p.until(t, "the grant trip", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "Studio read", func() bool { return len(p.app.C.Devices.Get().Machines) == 2 })
	// The address now names the shared sandbox: the same tab, a fresh level.
	p = loadConsole(t, reg, kept, pending, keys, at)
	p.until(t, "devices at the sandbox", func() bool { return len(p.app.C.Devices.Get().Machines) == 2 })
	return p
}
