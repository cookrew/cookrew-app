package app

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// accountFixture is a daemon's account:* channels, answered from memory.
type accountFixture struct {
	mu       sync.Mutex
	handle   func(channel string, args []json.RawMessage) any
	calls    []string
	presence int
}

func ok(v any) map[string]any         { return map[string]any{"ok": true, "value": v} }
func no(reason string) map[string]any { return map[string]any{"ok": false, "reason": reason} }
func arg(args []json.RawMessage, i int) map[string]string {
	var m map[string]string
	if i < len(args) {
		json.Unmarshal(args[i], &m)
	}
	return m
}
func argString(args []json.RawMessage, i int) string {
	var s string
	if i < len(args) {
		json.Unmarshal(args[i], &s)
	}
	return s
}

func (f *accountFixture) serve(conn net.Conn) {
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 1<<20), 1<<22)
	var wmu sync.Mutex
	for sc.Scan() {
		var call struct {
			T, Channel string
			ID         int64
			Args       []json.RawMessage
		}
		if json.Unmarshal(sc.Bytes(), &call) != nil {
			continue
		}
		// The window's own door (core/source/own.go): what the app asks of its machine's HTTP
		// API reaches the fixture as "GET /api/…" with the request's body, and its answer is
		// the route's JSON; nil is a route this fixture does not have (404).
		if call.T == "send" && call.Channel == "machine-own:fetch" && len(call.Args) == 2 {
			go f.serveDoor(conn, &wmu, call.Args[0], call.Args[1])
			continue
		}
		if call.T != "invoke" {
			continue
		}
		if call.Channel == "machine-own:ready" {
			wmu.Lock()
			json.NewEncoder(conn).Encode(map[string]any{"t": "result", "id": call.ID, "ok": true, "value": true})
			wmu.Unlock()
			continue
		}
		go func() {
			var value any = []any{}
			// SealPeerWords asks the desktop all the while the window is up (HeaderMore mounts it):
			// this Mac has no other computer waiting, and the call is no test's business.
			// The idle lock's presence ping rides every press (p8_user_input.go): counted, answered here.
			if call.Channel == "account:activity" {
				f.mu.Lock()
				f.presence++
				f.mu.Unlock()
				value = false
			} else if call.Channel != "seal:peers-waiting" {
				f.mu.Lock()
				f.calls = append(f.calls, call.Channel)
				value = f.handle(call.Channel, call.Args)
				f.mu.Unlock()
			}
			wmu.Lock()
			defer wmu.Unlock()
			json.NewEncoder(conn).Encode(map[string]any{"t": "result", "id": call.ID, "ok": true, "value": value})
		}()
	}
}

// doorPorts numbers the ports the fixtures open for the door's answers.
var doorPorts atomic.Int64

// serveDoor answers one request of the window's own door: the fixture's handle is asked for
// "<METHOD> <path>" (the query left off) with the body as its one argument.
func (f *accountFixture) serveDoor(conn net.Conn, wmu *sync.Mutex, askRaw, nonceRaw json.RawMessage) {
	var ask struct {
		URL    string `json:"url"`
		Method string `json:"method"`
		Body   *struct {
			Bytes string `json:"$bytes"`
		} `json:"body"`
	}
	var nonce string
	if json.Unmarshal(askRaw, &ask) != nil || json.Unmarshal(nonceRaw, &nonce) != nil {
		return
	}
	path := strings.TrimPrefix(ask.URL, source.OwnBase)
	if i := strings.IndexByte(path, '?'); i >= 0 {
		path = path[:i]
	}
	var args []json.RawMessage
	if ask.Body != nil {
		if raw, err := base64.StdEncoding.DecodeString(ask.Body.Bytes); err == nil && json.Valid(raw) {
			args = []json.RawMessage{raw}
		}
	}
	name := ask.Method + " " + path
	f.mu.Lock()
	f.calls = append(f.calls, name)
	value := f.handle(name, args)
	f.mu.Unlock()
	status, body := 200, []byte(nil)
	if value == nil {
		status, body = 404, []byte(`{"error":"Not found"}`)
	} else {
		body, _ = json.Marshal(value)
	}
	id := doorPorts.Add(1) + 9000
	event := func(channel string, args ...any) {
		json.NewEncoder(conn).Encode(map[string]any{"t": "event", "channel": channel, "args": args})
	}
	wmu.Lock()
	defer wmu.Unlock()
	event("$port:open", id, "machine-own:port", map[string]any{"nonce": nonce})
	event("$port:message", id, map[string]any{"t": "head", "status": status, "statusText": "", "headers": [][]string{{"content-type", "application/json"}}})
	event("$port:message", id, map[string]any{"t": "chunk", "data": map[string]any{"$bytes": base64.StdEncoding.EncodeToString(body)}})
	event("$port:message", id, map[string]any{"t": "end"})
	event("$port:close", id)
}

type accountHarness struct {
	t       *testing.T
	s       *Store
	view    *ui.Tester
	updates chan func()
	ctx     context.Context
}

func newAccountHarness(t *testing.T, f *accountFixture) *accountHarness {
	client, server := net.Pipe()
	t.Cleanup(func() { client.Close(); server.Close() })
	owner := source.NewOwner()
	owner.Link = ownerlink.New(client, owner.Dispatch)
	go f.serve(server)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	h := &accountHarness{t: t, updates: make(chan func(), 64), ctx: ctx}
	h.s = &Store{src: owner, ctx: ctx, update: func(fn func()) {
		select {
		case h.updates <- fn:
		case <-ctx.Done():
		}
	}}
	h.view = ui.NewTester(h.s.View, 1180, 900)
	h.s.refreshAccount()
	return h
}

func (h *accountHarness) wait(text string) {
	h.t.Helper()
	h.view.Frame()
	for !h.view.HasText(text) {
		select {
		case fn := <-h.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-h.ctx.Done():
			h.t.Fatalf("waiting for %q, visible: %q", text, h.view.Texts())
		}
		h.view.Frame()
	}
}

func (h *accountHarness) click(label string) {
	h.t.Helper()
	h.view.Frame()
	if err := h.view.Click(label); err != nil {
		h.t.Fatalf("click %q: %v; visible: %q", label, err, h.view.Texts())
	}
	h.view.Frame()
}

func (h *accountHarness) typeInto(label, text string) {
	h.t.Helper()
	h.click(label)
	h.view.Key(ui.Cmd, ui.KeyA)
	h.view.Type(text)
	h.view.Frame()
}

func TestAccountPanelSignedIn(t *testing.T) {
	name, granted, approved := "Fixture Person", false, false
	seatAt := time.Now().UnixMilli()
	seat := map[string]any{"id": "seat-1", "team": "@fixture/support", "account": "new-member", "source": "granted", "by": "fixture", "createdAt": seatAt}
	seats := func() []any {
		if granted {
			return []any{seat}
		}
		return []any{}
	}
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		face := map[string]any{"username": "fixture", "displayName": name, "claimedAt": 0, "devices": []any{
			map[string]any{"id": "mac", "kind": "desktop", "name": "Studio.local", "current": true},
			map[string]any{"id": "phone", "kind": "phone", "name": "Pocket", "lastSeenAt": time.Now().UnixMilli() - 3*60_000},
		}}
		switch channel {
		case "account:status":
			n := 1
			if approved {
				n = 0
			}
			return map[string]any{"username": "fixture", "displayName": name, "requests": n}
		case "account:profile":
			return ok(face)
		case "account:admittedDevices":
			return []any{map[string]any{"deviceId": "phone"}}
		case "account:setProfile":
			name = arg(args, 0)["displayName"]
			face["displayName"] = name
			return ok(face)
		case "account:seats":
			return ok(map[string]any{"serving": []any{map[string]any{"serviceId": "s", "slug": "support", "title": "Support", "team": "@fixture/support", "access": "account", "seats": seats()}}, "held": []any{}})
		case "account:teamSeats":
			return ok(seats())
		case "account:grantSeat":
			if a := arg(args, 0); a["slug"] != "support" || a["username"] != "new-member" {
				t.Errorf("grant %v", a)
			}
			granted = true
			return ok(seat)
		case "account:endSeat":
			if a := arg(args, 0); a["slug"] != "support" || a["id"] != "seat-1" {
				t.Errorf("end %v", a)
			}
			granted = false
			return ok(nil)
		case "account:requests":
			at := time.Now().UnixMilli() - 5000
			if approved {
				return map[string]any{"pending": []any{}, "answered": []any{map[string]any{"id": "r1", "kind": "join", "subject": "Fixture phone", "outcome": "joined", "at": at}}}
			}
			return map[string]any{"pending": []any{map[string]any{"id": "r1", "kind": "join", "device": "Fixture phone", "address": "", "at": at, "expiresAt": at + 600_000, "state": "waiting"}}, "answered": []any{}}
		case "account:decideRequest":
			if arg(args, 0)["match"] != "42" {
				return map[string]any{"ok": false, "reason": "bad_match", "triesLeft": 2}
			}
			approved = true
			return ok(map[string]any{"username": "fixture", "requests": 0})
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return map[string]any{"cutoff": 0}
		case "GET /api/events/query":
			// The bar's ARTIFACTS group reads the activity log at boot (m17_artifacts.go).
			return map[string]any{"events": []any{}}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait("FP")
	h.click(avatarTitle("fixture", 1))
	h.wait("@FIXTURE")
	h.wait("Fixture Person")
	h.click("EDIT")
	h.typeInto("Display name", "Updated Person")
	h.click("SAVE")
	h.wait("Updated Person")

	h.click(tabDevices)
	h.wait("Studio")
	h.wait("THIS MAC")
	h.wait("LAST SEEN 3m")
	h.click("Revoke Pocket")
	h.wait(revokeSentence("Pocket"))
	h.click("KEEP")

	h.click(tabSeats)
	h.wait("Support · free · 0 seats taken")
	h.click("GRANT A SEAT")
	h.typeInto("Grant a seat at Support by username", "new-member")
	h.click("GRANT")
	h.wait("@new-member · " + seatSentence(accountSeat{Source: "granted", By: "fixture", CreatedAt: seatAt}))
	h.click("END @new-member")
	h.wait("Support · free · 0 seats taken")

	h.click(tabRequests)
	h.wait("Fixture phone wants to join @fixture")
	h.typeInto("What number is on that Mac?", "37")
	h.click("APPROVE")
	h.wait("2 tries left.")
	h.typeInto("What number is on that Mac?", "42")
	h.click("APPROVE")
	h.wait("Fixture phone joined @fixture")
	h.wait(v3("d11.footer", nil))
	// The badge's count comes back with the status read the approval starts.
	for deadline := time.After(5 * time.Second); h.s.account.status.Requests != 0; {
		select {
		case fn := <-h.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		case <-deadline:
			t.Fatal("the badge kept its count")
		}
	}
}

func TestAccountPanelSignedOut(t *testing.T) {
	joined, joins := false, 0
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		switch channel {
		case "account:status":
			if joined {
				return map[string]any{"username": "joiner", "requests": 0}
			}
			return map[string]any{"username": nil, "requests": 0}
		case "account:oauthProviders":
			return []any{map[string]any{"id": "github", "label": "GitHub", "device": true}}
		case "account:browserSignIn":
			return no("unsupported")
		case "account:oauthStart":
			return map[string]any{"ok": false, "reason": "new_identity", "provider": "github", "suggest": "octo", "free": false, "email": "octo@example.com"}
		case "account:check":
			switch argString(args, 0) {
			case "taken-name", "octo":
				return "taken"
			}
			return "free"
		case "account:join":
			if arg(args, 0)["code"] != "7KQ4-M2XB" {
				t.Errorf("join %v", arg(args, 0))
			}
			if _, named := arg(args, 0)["name"]; named {
				t.Error("JoinCard sent a name; the renderer's does not")
			}
			joins++
			if joins == 1 {
				return no("bad_credentials")
			}
			joined = true
			return ok(map[string]any{"username": "joiner"})
		case "account:profile":
			return ok(map[string]any{"username": "joiner"})
		case "account:oauthCancel":
			return true
		case "GET /api/hitl/book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "GET /api/hitl/cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return map[string]any{"cutoff": 0}
		case "GET /api/events/query":
			// The bar's ARTIFACTS group reads the activity log at boot (m17_artifacts.go).
			return map[string]any{"events": []any{}}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait("?")
	h.click(cp("ACCOUNT_COPY.NO_ACCOUNT"))
	h.wait("Your Cookrew account")
	h.wait(cp("BROWSER_COPY.SIGN_IN_LEDE"))
	// The page is the way in until the registry says it has none; then the forms come back.
	h.click(cp("BROWSER_COPY.SIGN_IN"))
	h.wait(cp("V3.d9.signin.lede"))

	h.click("CREATE ACCOUNT")
	h.typeInto("Username", "taken-name")
	h.wait(takenSentence("taken-name"))
	h.wait("SIGN IN AS @TAKEN-NAME")
	h.typeInto("Username", "fresh-name")
	h.wait("free ✓")
	h.wait("CREATE @FRESH-NAME")

	// A provider identity nobody has: HandleCard, with the name checked as it is typed.
	h.click(continueLabel("GitHub"))
	h.wait(cp("PROVIDER_COPY.HANDLE_TITLE"))
	h.wait("@octo is taken. Pick another name.")
	h.typeInto("Username", "octo-two")
	h.wait("@octo-two is free.")
	h.click("BACK")

	// A code from another device: the first-run card's join half, then JoinCard.
	h.click("SIGN IN")
	h.click(cp("ACCOUNT_COPY.ASK_HAVE_CODE"))
	h.wait(cp("ACCOUNT_COPY.ASK_JOIN_TITLE"))
	h.typeInto(cp("ACCOUNT_COPY.JOIN_FIELD_LABEL"), "7kq4 m2xb")
	h.click("JOIN")
	h.wait(cp("ACCOUNT_COPY.JOIN_TITLE"))
	h.wait("7KQ4-M2XB")
	h.wait(cp("ACCOUNT_COPY.JOIN_ONCE"))
	h.click("JOIN")
	h.wait(cp("ACCOUNT_COPY.JOIN_CODE_SPENT"))
	h.click("JOIN")
	for h.s.account.status.Username != "joiner" {
		select {
		case fn := <-h.updates:
			fn()
		case <-h.ctx.Done():
			t.Fatal("the join did not land")
		}
	}
}

func TestAccountPanelConsoleFace(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/events/query" {
			// The bar's ARTIFACTS group reads the log (m17_artifacts.go): nothing to fold.
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"events":[]}`))
			return
		}
		if r.URL.Path == "/api/hitl/cutoff" {
			// And the machine's starting point (m17_artifacts.go · m17MachineCutoff).
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"cutoff":0}`))
			return
		}
		if r.URL.Path == "/api/hitl/book" {
			// And its HITL book (m17_artifacts.go · m17MachineBook): nothing marked.
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"cutoff":0,"rows":[]}`))
			return
		}
		if r.URL.Path != "/api/account" || r.Method != http.MethodGet {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"username":"fixture","displayName":"Console Fixture","initials":"CF","avatar":null,"requests":99}`))
	}))
	defer server.Close()
	client := api.NewConsole(func() string { return "fixture" })
	client.Enter(api.Scope{Base: server.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	updates := make(chan func(), 8)
	s := &Store{src: &source.Remote{API: client}, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.refreshAccount()
	select {
	case fn := <-updates:
		fn()
	case <-ctx.Done():
		t.Fatal("the account face was not read")
	}
	view := ui.NewTester(s.View, 800, 500)
	view.Frame()
	if !view.HasText("CF") || strings.Contains(strings.Join(view.Texts(), " "), "99") {
		t.Fatalf("the console shows the public face only: %q", view.Texts())
	}
	if err := view.Click("@fixture"); err == nil {
		view.Frame()
		if s.account.sheet != nil {
			t.Fatal("the console opened an account sheet it cannot write")
		}
	}
}
