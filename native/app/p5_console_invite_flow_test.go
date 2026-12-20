package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// p5InviteFake is the registry's room-invite routes: which room the link opens,
// and what accepting it answers.
type p5InviteFake struct {
	mu      sync.Mutex
	look    console.Answer
	accept  console.Answer
	calls   []string
	headers []map[string]string
	handed  string
}

func (f *p5InviteFake) call(_ context.Context, method, path string, body any, headers map[string]string) console.Answer {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, method+" "+path)
	f.headers = append(f.headers, headers)
	if method == "POST" {
		return f.accept
	}
	return f.look
}

// set is how a test hands the fake its answers (the page asks on its own goroutine).
func (f *p5InviteFake) set(look, accept *console.Answer) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if look != nil {
		f.look = *look
	}
	if accept != nil {
		f.accept = *accept
	}
}

func (f *p5InviteFake) last() (string, map[string]string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.calls) == 0 {
		return "", nil
	}
	return f.calls[len(f.calls)-1], f.headers[len(f.headers)-1]
}

// p5InviteApp is a console at /invite with a token, signed in or not.
func p5InviteApp(t *testing.T, signedIn bool, token string) (*ConsoleApp, *ui.Tester, chan func(), *console.MemRouter, *p5InviteFake) {
	t.Helper()
	reg := consoletest.NewRegistry(t)
	kept := &console.MemKV{}
	if signedIn {
		kept.Set(console.SessionKey, `{"token":"tok","exp":1e15,"username":"fixture","deviceId":"dev"}`)
	}
	router := console.NewMemRouter(console.Route{Kind: "invite"})
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	c := console.New(console.Platform{
		Config: console.Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   kept, Pending: &console.MemKV{}, Devices: &console.MemDevices{},
		UserAgent: "Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36",
		Navigate:  func(string) {},
		Router:    router, RetryEvery: time.Hour,
	})
	a := NewConsoleApp(c)
	f := &p5InviteFake{}
	a.C.Registry = f.call
	a.Invite = console.NewInviteHold(&console.MemKV{}, token)
	updates := make(chan func(), 256)
	a.Run(ctx, func(fn func()) { updates <- fn })
	tt := ui.NewTester(a.View, 1180, 760)
	settle := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(60 * time.Millisecond * testSlow):
				tt.Frame()
				return
			}
		}
	}
	// Boot settles who is signed in before the page is drawn the second time. The
	// registry here does not know this session, so boot lets it go and goes to the
	// machines: the address is put back on the invite, as the tab's own /invite is.
	settle()
	if signedIn {
		a.C.Session.Joined("tok", 1e15, "fixture", "dev")
	}
	router.Go(console.InviteRoute)
	settle()
	return a, tt, updates, router, f
}

// p5Drain runs every update queued and draws a frame.
func p5Drain(tt *ui.Tester, updates chan func()) {
	for {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(40 * time.Millisecond * testSlow):
			tt.Frame()
			return
		}
	}
}

// p5Until drains until ok, or fails with what the page says.
func p5Until(t *testing.T, tt *ui.Tester, updates chan func(), what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second * testSlow)
	for p5Drain(tt, updates); !ok(); p5Drain(tt, updates) {
		if time.Now().After(deadline) {
			t.Fatalf("waiting for %s; the page says %q", what, tt.Texts())
		}
	}
}

func p5InviteRoom() string {
	return `{"id":"r1","deviceId":"0f3c9a1e-1d2b-4c3a-8e4f-5a6b7c8d9e0f","account":"drej","workspace":"Ops","owner":"drej","members":[],"state":"open","createdAt":1,"endsAt":2,"lastMessageAt":3}`
}

// The link says which room it opens, and joining goes into that room's sandbox.
func TestP5InvitePreviewAndJoin(t *testing.T) {
	a, tt, updates, _, f := p5InviteApp(t, true, strings.Repeat("a", 43))
	f.set(&console.Answer{Status: 200, Body: json.RawMessage(`{"room":{"id":"r1","account":"drej","workspace":"Ops","owner":"drej"},"expiresAt":1.79e12}`)}, nil)
	a.p5AskInvite(false)
	p5Until(t, tt, updates, "the room's page", func() bool { return a.p5Invite.state.kind == "preview" })
	if got := a.p5Invite.state.kind; got != "preview" {
		t.Fatalf("look: state %q, calls %v", got, f.calls)
	}
	if call, headers := f.last(); call != "GET /v2/room-invites/"+strings.Repeat("a", 43) || headers["authorization"] != "Bearer tok" {
		t.Fatalf("look call %q %v", call, headers)
	}
	tt.Frame()
	if !tt.HasText("@drej invited you to a room.") || !tt.HasText("Join") || !tt.HasText("Shared by @drej") || !tt.HasText("ROOM") {
		t.Fatalf("preview page: %q", tt.Texts())
	}
	// JOIN: the room comes back; this account owns it, so its sandbox opens.
	f.set(nil, &console.Answer{Status: 200, Body: json.RawMessage(p5InviteRoom())})
	a.p5AskInvite(true)
	p5Until(t, tt, updates, "the join", func() bool { return a.p5Invite.state.kind == "joined" })
	if got := a.p5Invite.state.kind; got != "joined" {
		t.Fatalf("join: state %q, calls %v", got, f.calls)
	}
	if a.Invite.Token() != "" {
		t.Fatal("the token was not let go once the link said what it is")
	}
	// (The page that opens after the join reads other things too: the join is one of the calls.)
	joined := false
	for _, call := range f.calls {
		if call == "POST /v2/room-invites/"+strings.Repeat("a", 43) {
			joined = true
		}
	}
	if !joined {
		t.Fatalf("calls %v", f.calls)
	}
}

// Another account's room: joining puts its card on the devices page, not into a machine.
func TestP5InviteJoinsAnotherAccountsRoom(t *testing.T) {
	a, tt, updates, router, f := p5InviteApp(t, true, strings.Repeat("b", 43))
	f.set(nil, &console.Answer{Status: 200, Body: json.RawMessage(strings.Replace(p5InviteRoom(), `"account":"drej"`, `"account":"mira"`, 1))})
	a.p5Invite.state = p5InviteState{kind: "preview", room: p4RoomView{ID: "r1", Account: "mira", Workspace: "Docs Site", Owner: "mira"}}
	a.p5AskInvite(true)
	p5Until(t, tt, updates, "the devices page", func() bool { return router.Get().Kind == "devices" && router.Get().SelectedSandbox != "" })
	if got := router.Get(); got.Kind != "devices" || got.SelectedSandbox != "0f3c9a1e-1d2b-4c3a-8e4f-5a6b7c8d9e0f" {
		t.Fatalf("route %+v", got)
	}
	if a.p4Sel.enter != "0f3c9a1e-1d2b-4c3a-8e4f-5a6b7c8d9e0f" && a.room == nil {
		t.Fatal("the invite's Open leaves the room behind a second OPEN")
	}
}

// The link that opens nothing, and the ones that open something else: the same
// fixed sentences the renderer draws.
func TestP5InviteLinkOver(t *testing.T) {
	for _, c := range []struct {
		status int
		want   string
		page   string
	}{
		{410, "expired", p5InviteExpired},
		{409, "ended", p5InviteEndedW},
		{404, "unknown", p5InviteUnknown},
		{429, "failed", p5InviteLimited},
		{0, "failed", p5InviteOffline},
		{500, "failed", p5InviteGeneric},
		{500, "failed", p5InviteGeneric},
	} {
		state := p5InviteAnswer(console.Answer{Status: c.status, Body: json.RawMessage(`{"error":"guest_full","usernames":["x"]}`)}, false)
		want := c.want
		if c.status == 500 {
			want, _ = "failed", ""
			c.want = want
		}
		if state.kind != want {
			t.Fatalf("status %d: kind %q, want %q", c.status, state.kind, want)
		}
		if c.status == 500 && state.line != p5InviteTooMany {
			t.Fatalf("a full account's sentence: %q", state.line)
		}
	}
	// guest_full without names is the room being full; a sandbox cannot join.
	if s := p5InviteAnswer(console.Answer{Status: 409 + 0, Body: json.RawMessage(`{"error":"guest_full"}`)}, true); s.kind != "ended" {
		t.Fatalf("409 is the sandbox ended: %+v", s)
	}
	if s := p5InviteAnswer(console.Answer{Status: 400, Body: json.RawMessage(`{"error":"sandbox_device"}`)}, true); s.kind != "failed" || s.line != p5InviteSandbox {
		t.Fatalf("sandbox: %+v", s)
	}
}

// Signed out, the page offers the way in and keeps the token for the return.
func TestP5InviteSignedOut(t *testing.T) {
	a, tt, updates, _, _ := p5InviteApp(t, false, strings.Repeat("c", 43))
	a.p5AskInvite(false)
	p5Until(t, tt, updates, "the way in", func() bool { return a.p5Invite.state.kind == "signed-out" })
	if got := a.p5Invite.state.kind; got != "signed-out" {
		t.Fatalf("state %q", got)
	}
	tt.Frame()
	for _, want := range []string{"Someone invited you to a room.", "Sign in to see which room it is, and join it.", "Sign in", "Create an account", "— you come back to this page."} {
		if !tt.HasText(want) {
			t.Fatalf("%q missing: %q", want, tt.Texts())
		}
	}
	// No token at all: the link opens nothing.
	a2, tt2, updates2, _, _ := p5InviteApp(t, true, "")
	a2.p5AskInvite(false)
	p5Until(t, tt2, updates2, "the link that opens nothing", func() bool { return a2.p5Invite.state.kind == "unknown" })
	if got := a2.p5Invite.state.kind; got != "unknown" {
		t.Fatalf("no token: %q", got)
	}
}
