package app

import (
	"encoding/base64"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// P8's parity: the console's own pages (ConsoleShell, ConsoleDevicesView,
// ConsoleDeviceCanvas, ConsolePushItem, NewerBuild) against the renderer. The
// references are parity/ref/p8-<scene>.png, shot by parity/ref-p8.mjs from
// parity/ref-fixture/console.html on console-scenes.json — the data handed
// here to the fake registry and Mac (consoletest), walked to each scene the
// way TestConsoleFlow walks it.
//
//	go test ./app -run P8Parity -v

type p8Data struct {
	Username   string           `json:"username"`
	Studio     string           `json:"studio"`
	Desktops   []map[string]any `json:"desktops"`
	Fleet      map[string]any   `json:"fleet"`
	PushRows   []map[string]any `json:"pushRows"`
	SignInLine string           `json:"signInLine"`
	Notice     string           `json:"notice"`
	Providers  []map[string]any `json:"providers"`
	Orders     []map[string]any `json:"orders"`
	// Rooms is the account's rooms (console-scenes.json · rooms): the selected sandbox's.
	Rooms []map[string]any `json:"rooms"`
}

func p8Load(t *testing.T) p8Data {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "console-scenes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var d p8Data
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	return d
}

// p8Console walks a fresh console to the scene's level: signed out, signed in
// before the gate, or past it with Studio read.
func p8Console(t *testing.T, d p8Data, level string, more ...func(*consoletest.Registry)) *consolePage {
	t.Helper()
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(i * 7)
	}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": d.Studio, "grant": "the-pass", "fleet": d.Fleet})
	reg := consoletest.NewRegistry(t)
	reg.Macs[d.Studio] = mac
	reg.Desktops = d.Desktops
	reg.Push.Key = "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A" // 0x04 and a point's 64 bytes
	reg.Push.Rows = d.PushRows
	for _, fn := range more {
		fn(reg)
	}
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	if level == "signed-out" {
		return p
	}
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return strings.HasPrefix(p.went1(), reg.AuthOrigin+"/authorize") })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the gate", func() bool {
		return p.tt.HasText("Prove it’s you once to see inside your machines. It lasts twelve hours on this browser.") && p.tt.HasText("Update Cookrew on Old box.")
	})
	if level == "gate" {
		return p
	}
	p.click(t, "Use the account password")
	p.until(t, "the grant trip", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "Studio read", func() bool {
		ms := p.app.C.Devices.Get().Machines
		return len(ms) == 2 && ms[0].Standing == "live" && p.tt.HasText("2 WORKSPACES")
	})
	return p
}

// p8Shot renders view at the reference size and holds the whole frame and each
// named part of it to the budget.
func p8Shot(t *testing.T, name string, view func(*ui.Context), parts map[string]image.Rectangle) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	ui.Render(view, 1180, 760, 1)
	got := ui.Render(view, 1180, 760, 1)
	writePNG(t, filepath.Join(out, "p8-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p8-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p8.mjs %s", name, err, name)
	}
	sub := func(img image.Image, r image.Rectangle) image.Image {
		return img.(interface {
			SubImage(image.Rectangle) image.Image
		}).SubImage(r)
	}
	all := map[string]image.Rectangle{"frame": image.Rect(0, 0, 1180, 760)}
	for k, r := range parts {
		all[k] = r
	}
	for part, r := range all {
		mean, off, diff := compare(sub(got, r), sub(ref, r))
		if part == "frame" {
			writePNG(t, filepath.Join(out, "p8-"+name+"-diff.png"), diff)
		}
		t.Logf("%-12s %-8s %v mean |Δ| %.2f / 255, %.1f%% off", name, part, r, mean, off*100)
		if mean > 4.5 || off > 0.06 {
			t.Errorf("%s/%s drifted from the renderer: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%); see parity/out/p8-%s-diff.png",
				name, part, mean, off*100, name)
		}
	}
}

// The top bar's band, the same on every Devices scene.
var p8Bar = image.Rect(0, 0, 1180, 49)

func TestP8ParitySignIn(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "signed-out")
	p8Shot(t, "signin", p.app.View, nil)
	p.app.line = d.SignInLine
	p8Shot(t, "signin-line", p.app.View, nil)
	// Finding out who is signed in: the mark alone.
	p8Shot(t, "starting", func(c *ui.Context) {
		RegisterFonts()
		p.app.startingPage(c, InkOf("", c.Theme().Dark))
	}, nil)
}

func TestP8ParityGate(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "gate")
	p8Shot(t, "gate", p.app.View, map[string]image.Rectangle{"bar": p8Bar, "gate": image.Rect(14, 59, 1166, 178)})
}

func TestP8ParityDevices(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open")
	// ConsoleDeviceCanvas's own pieces, each by itself: the dashed new-device tile and the door top left.
	p8Shot(t, "devices", p.app.View, map[string]image.Rectangle{"bar": p8Bar,
		"new-tile": image.Rect(820, 224, 1132, 428), "door": image.Rect(8, 58, 130, 96)})

	devices := func(view console.View, notice string) func(*ui.Context) {
		return func(c *ui.Context) {
			RegisterFonts()
			p.app.devicesPage(c, InkOf("", c.Theme().Dark), view, notice)
		}
	}
	// A notice over the canvas, and a machine being opened (the runtime's words; their own scenes).
	p8Shot(t, "notice", devices(console.View{Kind: "devices"}, d.Notice), map[string]image.Rectangle{"notice": image.Rect(14, 59, 1166, 134)})
	p8Shot(t, "entering", devices(console.View{Kind: "entering", Machine: d.Studio}, ""), map[string]image.Rectangle{"opening": image.Rect(505, 615, 675, 671)})

	// A newer build out there (the watch's answer).
	p.app.newer.newer = true
	p8Shot(t, "newer", p.app.View, map[string]image.Rectangle{"newer": image.Rect(445, 4, 735, 66)})
	p.app.newer.newer = false

	// The account's menu, its notifications blocked by this browser (the page's env; the registry's rows).
	p.click(t, "Account @"+d.Username)
	p.until(t, "the browsers told", func() bool { return len(p.app.push.rows) == 2 })
	p.app.push.status, p.app.push.line = "blocked", ""
	p8Shot(t, "menu", p.app.View, map[string]image.Rectangle{"menu": image.Rect(950, 38, 1176, 390)})
}

// TestP8ParityClouds: ConsoleDeviceCanvas's sandboxes — an order on its way as
// a tile of the row, and the New device sheet with Cookrew Cloud offering one.
func TestP8ParityClouds(t *testing.T) {
	d := p8Load(t)
	p := p8Console(t, d, "open", func(reg *consoletest.Registry) { reg.Providers, reg.Orders = d.Providers, d.Orders })
	p.until(t, "the order's tile", func() bool { return p.tt.HasText("Sandbox one") })
	p8Shot(t, "pending", p.app.View, map[string]image.Rectangle{"tile": image.Rect(616, 255, 852, 412)})

	p.app.devices.openNewDevice()
	p.until(t, "Cookrew Cloud's offer", func() bool { return p.tt.HasText("START CLOUD SANDBOX") || p.tt.HasText("Start cloud sandbox") })
	p8Shot(t, "sheet", p.app.View, map[string]image.Rectangle{"sheet": image.Rect(356, 180, 824, 580)})
}
