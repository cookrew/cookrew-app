package console

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

const macID = "1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516"

type page struct {
	c         *Console
	router    *MemRouter
	mu        sync.Mutex
	went      []string
	scope     []string
	signedOut atomic.Int32 // times the device was told nobody is signed in
}

func (p *page) lastNavigation() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.went) == 0 {
		return ""
	}
	return p.went[len(p.went)-1]
}

// openPage is the console loaded in a browser whose storage and key are these.
func openPage(t *testing.T, reg *consoletest.Registry, kept, pending *MemKV, keys *MemDevices, at Route) *page {
	p := &page{router: NewMemRouter(at)}
	p.c = New(Platform{
		Config: Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   kept, Pending: pending, Devices: keys,
		UserAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
		Navigate: func(u string) {
			p.mu.Lock()
			p.went = append(p.went, u)
			p.mu.Unlock()
		},
		Router: p.router, RetryEvery: 100 * time.Millisecond,
		SignedOut: func() { p.signedOut.Add(1) },
	})
	p.c.OnScope(func(id string) {
		p.mu.Lock()
		p.scope = append(p.scope, id)
		p.mu.Unlock()
	})
	p.c.Runtime.Boot(context.Background())
	return p
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func viewOf(p *page) View {
	v, _ := p.c.Runtime.State()
	return v
}

// backFrom is the browser coming back to /auth/complete from the auth host.
func backFrom(reg *consoletest.Registry, navigated string) Route {
	code, state := reg.Approve(navigated)
	return ParseRoute("/auth/complete", "?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(state))
}

func TestConsoleSignInToTheAccountsMachines(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(200 - i)
	}
	fleet := map[string]any{"machine": map[string]any{"id": macID, "name": "Studio"}, "workspaces": []any{
		map[string]any{"id": "w1", "name": "Cookrew", "agents": []any{map[string]any{"id": "a1", "name": "Ada", "phase": "waiting"}}}}}
	gauges := map[string]any{"cpuPercent": 12}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "the-pass", "fleet": fleet, "gauges": gauges})
	reg := consoletest.NewRegistry(t)
	reg.Macs[macID] = mac
	reg.Desktops = []map[string]any{
		{"id": macID, "name": "Studio", "online": true, "appVersion": "0.6.9", "profile": map[string]any{"os": "darwin"}},
		{"id": "00000000-0000-8000-8000-000000000001", "name": "Old box", "online": true, "appVersion": "0.5.2"},
		{"id": "00000000-0000-8000-8000-000000000002", "name": "Laptop", "online": false, "signedIn": false, "profile": map[string]any{"os": "linux"}},
	}
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}

	// 1. Nobody is signed in: the way in.
	p := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	if r := p.c.Runtime.SignIn(context.Background()); !r.OK {
		t.Fatalf("sign-in did not start: %s", r.Message)
	}
	// The verifier waits in the browser's lasting storage (console-session.ts, 4d67f6114), not the tab's.
	if _, ok := kept.Get(PendingKey); !ok {
		t.Fatal("the verifier was not kept for the round trip")
	}

	// 2. Back from the auth host: the page loads again at /auth/complete — and Chrome, coming back
	// from the auth host's COOP page, hands the tab an older copy of its session storage, without
	// the verifier (the owner's "not started in this browser", 2026-12-19). The way back still finds it.
	pending = &MemKV{}
	p = openPage(t, reg, kept, pending, keys, backFrom(reg, p.lastNavigation()))
	waitFor(t, "devices", func() bool { return viewOf(p).Kind == "devices" })
	if s := p.c.Session.Get(); s.Status != StatusIn || s.Username != "drej" {
		t.Fatalf("session %+v", s)
	}
	if _, ok := pending.Get(PendingKey); ok {
		t.Fatal("the verifier outlived its round trip")
	}
	// A code spent once is not spent again: a second page at the same address is not signed in by it.
	waitFor(t, "the gate closed", func() bool { return p.c.Gate.Get().Status == "closed" })
	if g := p.c.Gate.Get(); g.Ways == nil || !g.Ways.Password || g.Ways.Passkey {
		t.Fatalf("gate ways %+v", g.Ways)
	}

	// The machines are listed but nothing inside is drawn before the gate.
	waitFor(t, "the list", func() bool { return len(p.c.Devices.Get().Machines) == 3 })
	st := p.c.Devices.Get()
	if st.Machines[0].Standing != "locked" || st.Machines[1].Standing != "outdated" || st.Machines[1].Say != "Update Cookrew on Old box." ||
		st.Machines[2].Standing != "offline" || st.Machines[2].Say != "Laptop is signed out. Run cookrew login on it." {
		t.Fatalf("standings %+v", st.Machines)
	}

	// 3. Prove it's you by password, on the auth host: the pass comes back with the page.
	p.c.Gate.WithPassword(context.Background(), "/")
	waitFor(t, "the grant trip", func() bool { return p.lastNavigation() != "" })
	p = openPage(t, reg, kept, pending, keys, backFrom(reg, p.lastNavigation()))
	waitFor(t, "the gate open", func() bool { return p.c.Gate.Get().Status == "open" })

	// 4. On screen, each readable machine is read through its door: entered with the pass, its key kept.
	stop := p.c.Devices.Watch()
	defer stop()
	waitFor(t, "Studio live", func() bool {
		ms := p.c.Devices.Get().Machines
		return len(ms) == 3 && ms[0].Standing == "live"
	})
	if tok := p.c.MachineToken(macID); tok == "" {
		t.Fatal("the door's key was not kept")
	}
	var snap struct {
		Machine struct{ Name string }
	}
	json.Unmarshal(p.c.Devices.Get().Machines[0].Snapshot, &snap)
	if snap.Machine.Name != "Studio" {
		t.Fatalf("snapshot %s", p.c.Devices.Get().Machines[0].Snapshot)
	}
	if g := p.c.Calls.GaugesOf(context.Background(), macID); string(g) == "" {
		t.Fatal("no gauges")
	}
	if sealedReads(t, mac) != 0 {
		t.Fatal("read sealed with no code held")
	}

	// 5. The machine's own screen handed over its connect code: every read from here is sealed end to end.
	kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))
	before := plainReads(t, mac)
	if f := p.c.Calls.FleetOf(context.Background(), macID); f == nil {
		t.Fatal("the sealed read answered nothing")
	}
	if !p.c.Relay.SealedWith(macID) {
		t.Fatal("no sealed session")
	}
	if _, ok := kept.Get(CodeKey(macID) + ":seal2"); !ok {
		t.Fatal("v2 was not pinned")
	}
	waitFor(t, "sealed reads", func() bool { return sealedReads(t, mac) >= 2 })
	if plainReads(t, mac) != before {
		t.Fatal("a read went plain once the machine was sealed")
	}

	// 6. Into the machine: the scope is entered, the address names it.
	p.c.Runtime.Open(macID, "", "", "")
	waitFor(t, "machine", func() bool { return viewOf(p).Kind == "machine" })
	p.mu.Lock()
	entered := append([]string(nil), p.scope...)
	p.mu.Unlock()
	if len(entered) == 0 || entered[len(entered)-1] != macID {
		t.Fatalf("scope %v", entered)
	}
	// It refuses this browser's key: its door is asked again with the connect code held, sealed, and the
	// pin that keeps it from ever being reached in the clear stands.
	kept.Set(TokenKey(macID), "a key it no longer takes")
	plain := plainReads(t, mac)
	p.c.Runtime.KeyRefused(macID)
	waitFor(t, "the machine again", func() bool {
		key, _ := kept.Get(TokenKey(macID))
		return key != "" && key != "a key it no longer takes" && viewOf(p).Kind == "machine"
	})
	for _, key := range []string{CodeKey(macID), pinKey(macID)} {
		if _, ok := kept.Get(key); !ok {
			t.Fatalf("a refused key took %s with it", key)
		}
	}
	if plainReads(t, mac) != plain {
		t.Fatal("a machine that spoke sealed was read in the clear after it refused a key")
	}
	if n := p.signedOut.Load(); n != 0 {
		t.Fatalf("told %d times of a sign-out while signed in", n)
	}
	// A machine that joined the account after the list was read (a sandbox opened the moment its
	// order is ready) is found by one more read: the person is told about it, not that it is not theirs.
	const late = "00000000-0000-8000-8000-0000000000aa"
	reg.Mu.Lock()
	reg.Desktops = append(reg.Desktops, map[string]any{"id": late, "name": "Sandbox 1", "online": false})
	reg.Mu.Unlock()
	p.c.Runtime.Open(late, "", "", "")
	waitFor(t, "the late machine's own sentence", func() bool {
		_, n := p.c.Runtime.State()
		return viewOf(p).Kind == "devices" && n != ""
	})
	if _, n := p.c.Runtime.State(); n == NotYours || !strings.Contains(n, "Sandbox 1") {
		t.Fatalf("a machine that joined after the list was read: %q", n)
	}
	// One that is up is gone into, with no word about whose it is.
	const lateUp = "00000000-0000-8000-8000-0000000000ab"
	second := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": lateUp, "grant": "the-pass", "fleet": map[string]any{"machine": map[string]any{"id": lateUp, "name": "Sandbox 2"}, "workspaces": []any{}}, "gauges": gauges})
	reg.Mu.Lock()
	reg.Macs[lateUp] = second
	reg.Desktops = append(reg.Desktops, map[string]any{"id": lateUp, "name": "Sandbox 2", "online": true, "appVersion": "0.6.9", "profile": map[string]any{"os": "linux"}})
	reg.Mu.Unlock()
	p.c.Runtime.Open(lateUp, "", "", "")
	waitFor(t, "the late machine", func() bool { return viewOf(p).Kind == "machine" && viewOf(p).Machine == lateUp })
	if _, n := p.c.Runtime.State(); n != "" {
		t.Fatalf("going into a machine that joined late said %q", n)
	}
	// A list that cannot be read says nothing about whose a machine is.
	SeekPause = 20 * time.Millisecond
	reg.Mu.Lock()
	reg.DesktopsDown = true
	reg.Mu.Unlock()
	p.c.Runtime.Open("00000000-0000-8000-8000-0000000000ac", "", "", "")
	waitFor(t, "the list that failed", func() bool { return viewOf(p).Kind == "devices" })
	if _, n := p.c.Runtime.State(); n == NotYours {
		t.Fatal("a list that could not be read said the machine is not the account's")
	}
	reg.Mu.Lock()
	reg.DesktopsDown = false
	reg.Mu.Unlock()
	p.c.Runtime.Leave()
	// A machine that is not the account's is not entered.
	p.c.Runtime.Open("00000000-0000-8000-8000-0000000000ff", "", "", "")
	waitFor(t, "back", func() bool { _, n := p.c.Runtime.State(); return n == NotYours })

	// 7. Signed out: ended at the registry, and nothing of the machines is kept.
	p.c.Runtime.SignOut(context.Background())
	waitFor(t, "signed out", func() bool { return viewOf(p).Kind == "sign-in" })
	if _, n := p.c.Runtime.State(); n == UntoldSignOut {
		t.Fatal("the registry was not told")
	}
	for _, k := range kept.Keys() {
		if k == TokenKey(macID) || k == CodeKey(macID) || k == GrantKey || k == SessionKey {
			t.Fatalf("%s outlived the sign-out", k)
		}
	}
	if p.signedOut.Load() == 0 {
		t.Fatal("what the device holds outside its stores was not told of the sign-out")
	}
}

func macLog(t *testing.T, mac string) []struct {
	Path   string
	Sealed bool
} {
	res, err := http.Get(mac + "/__log")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var seen []struct {
		Path   string
		Sealed bool
	}
	json.NewDecoder(res.Body).Decode(&seen)
	return seen
}

func sealedReads(t *testing.T, mac string) int {
	n := 0
	for _, s := range macLog(t, mac) {
		if s.Sealed && s.Path == "/api/fleet" {
			n++
		}
	}
	return n
}

func plainReads(t *testing.T, mac string) int {
	n := 0
	for _, s := range macLog(t, mac) {
		if !s.Sealed && s.Path == "/api/fleet" {
			n++
		}
	}
	return n
}
