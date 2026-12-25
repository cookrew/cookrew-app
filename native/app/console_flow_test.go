package app

import (
	"context"
	"encoding/base64"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

const flowMac = "1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516"

type consolePage struct {
	app     *ConsoleApp
	tt      *ui.Tester
	updates chan func()
	mu      sync.Mutex
	went    []string
}

func (p *consolePage) settle() {
	for {
		select {
		case fn := <-p.updates:
			fn()
		case <-time.After(150 * time.Millisecond * testSlow):
			p.tt.Frame()
			return
		}
	}
}

// until settles until ok, or fails with what the page says.
func (p *consolePage) until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second * testSlow)
	for p.settle(); !ok(); p.settle() {
		if time.Now().After(deadline) {
			t.Fatalf("waiting for %s; the page says %q", what, p.tt.Texts())
		}
	}
}

func (p *consolePage) click(t *testing.T, label string) {
	t.Helper()
	if err := p.tt.Click(label); err != nil {
		t.Fatalf("click %q: %v\n%q", label, err, p.tt.Texts())
	}
	p.settle()
}

func (p *consolePage) went1() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.went) == 0 {
		return ""
	}
	return p.went[len(p.went)-1]
}

func loadConsole(t *testing.T, reg *consoletest.Registry, kept, pending *console.MemKV, keys *console.MemDevices, at console.Route) *consolePage {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	p := &consolePage{updates: make(chan func(), 256)}
	c := console.New(console.Platform{
		Config: console.Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   kept, Pending: pending, Devices: keys, UserAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0 Safari/537.36",
		Navigate: func(u string) {
			p.mu.Lock()
			p.went = append(p.went, u)
			p.mu.Unlock()
		},
		Router: console.NewMemRouter(at), RetryEvery: 100 * time.Millisecond,
	})
	p.app = NewConsoleApp(c)
	p.app.Run(ctx, func(fn func()) { p.updates <- fn })
	p.tt = ui.NewTester(p.app.View, 1180, 760)
	return p
}

func backTo(reg *consoletest.Registry, went string) console.Route {
	code, state := reg.Approve(went)
	return console.ParseRoute("/auth/complete", "?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(state))
}

func TestConsoleFlow(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(i * 7)
	}
	fleet := map[string]any{"machine": map[string]any{"id": flowMac, "name": "Studio"}, "workspaces": []any{
		map[string]any{"id": "w1", "name": "Cookrew", "agents": []any{}}}}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": flowMac, "grant": "the-pass",
		"fleet": fleet, "gauges": map[string]any{"cpuPercent": 12}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[flowMac] = mac
	reg.Desktops = []map[string]any{
		{"id": flowMac, "name": "Studio", "online": true, "appVersion": "0.6.9", "profile": map[string]any{"os": "darwin"}},
		{"id": "00000000-0000-8000-8000-000000000001", "name": "Old box", "online": true, "appVersion": "0.5.2"},
	}
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}

	// The way in: the TS page's words, and the sign-in leaves for the auth host.
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("A workspace for people and AI agents to make ideas real.") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return strings.HasPrefix(p.went1(), reg.AuthOrigin+"/authorize") })

	// Back signed in: no Devices level (owner 2026-12-19), the gate alone on the card.
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the gate", func() bool {
		return p.tt.HasText("Prove it’s you once to see inside your machines. It lasts twelve hours on this browser.")
	})
	if !p.tt.HasText("Use the account password") {
		t.Fatalf("no way through the gate: %q", p.tt.Texts())
	}
	for _, gone := range []string{"Devices", "DEVICES", "Search agents, browsers, notes…"} {
		if p.tt.HasText(gone) {
			t.Fatalf("the Devices level is still drawn (%q): %q", gone, p.tt.Texts())
		}
	}

	// The pass by password, typed on the auth host; back with it, the console goes into Studio
	// by itself: the whole app, on its relay address.
	p.click(t, "Use the account password")
	p.until(t, "the grant trip", func() bool { return p.went1() != "" })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the machine", func() bool {
		v, _ := p.app.C.Runtime.State()
		return v.Kind == "machine" && p.app.machine != nil
	})
	// Its ＋ Room reads the account's cloud offers too (the phone opens into a machine, not Devices).
	reg.Mu.Lock()
	reg.Providers = []map[string]any{{"account": "cookrew-cloud", "deviceId": flowMac, "name": "Cookrew Cloud", "official": true, "online": true,
		"sandboxes": map[string]any{"capacity": 4, "free": 4, "lifetimeMs": 86400000}}}
	reg.Mu.Unlock()
	panel, _ := p.app.machine.sandboxes()
	if panel == nil {
		t.Fatal("the machine's store cannot order cloud sandboxes")
	}
	p.app.machine.loadSandboxProviders(panel)
	p.until(t, "the cloud offer", func() bool {
		offer := pickOffer(offeredProviders(panel.providers))
		return offer != nil && offer.Online && offer.Sandboxes.Free == 4
	})
	// Left (it is not gone into again by itself straight away): the card offers it.
	p.app.C.Runtime.Leave()
	p.until(t, "the card", func() bool { return p.app.machine == nil && p.tt.HasText("Open Studio") })
	// The way back in is named as the list names it and stands on the fleet the list read:
	// the crew is there at the first frame, as a machine entered on the desktop's is.
	p.until(t, "the list's read of Studio", func() bool { return p.app.machineDoor(flowMac).FirstFleet != nil })
	if d := p.app.machineDoor(flowMac); d.Kind != DoorMachine || d.MachineID != flowMac || d.Name != "Studio" ||
		len(d.FirstFleet.Workspaces) != 1 || d.FirstFleet.Workspaces[0].Name != "Cookrew" {
		t.Fatalf("the way into Studio: %+v, fleet %+v", d, d.FirstFleet)
	}
	if d := p.app.machineDoor("00000000-0000-8000-8000-00000000ffff"); d.Name != "" || d.FirstFleet != nil {
		t.Fatalf("a machine the list does not hold has a name or a fleet: %+v", d)
	}

	// The avatar's one menu: out, and nothing of the machines is kept.
	p.click(t, "Account @drej and menu")
	p.click(t, "Sign out")
	p.until(t, "signed out", func() bool { return p.tt.HasText("Sign in") })
	if _, ok := kept.Get(console.TokenKey(flowMac)); ok {
		t.Fatal("Studio's key outlived the sign-out")
	}
}

func TestConsoleInitials(t *testing.T) {
	for in, want := range map[string]string{"drej": "DR", "ada lovelace": "AL", "._ab": "AB", "  ": "?", "x": "X", "ivan.İnce": "Iİ", "中文": "中文"} {
		if got := consoleInitials(in); got != want {
			t.Errorf("consoleInitials(%q) = %q, want %q", in, got, want)
		}
	}
}
