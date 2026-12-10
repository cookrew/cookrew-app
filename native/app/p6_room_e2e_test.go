//go:build !js

package app

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// signedInDesk is an isolated cookrewd signed in as @drej on a local cookrew.dev
// (account.json with a session the registry knows, nothing to unlock), as the
// GuestMachine e2e seeds one.
func signedInDesk(t *testing.T, repo string, port int, registry, session string, exp int64) *source.Owner {
	t.Helper()
	// The device's key is Ed25519, as account-v2.ts makes one: the guest's proof is signed with it.
	pubKey, privKey, _ := ed25519.GenerateKey(rand.Reader)
	b64 := func(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
	pub := map[string]string{"kty": "OKP", "crv": "Ed25519", "x": b64(pubKey)}
	private := map[string]string{"kty": "OKP", "crv": "Ed25519", "x": pub["x"], "d": b64(privKey.Seed())}
	owner, _ := guestDaemon(t, repo, port, []string{"COOKREW_REGISTRY=" + registry}, func(home string) {
		writeJSONFile(t, filepath.Join(home, ".cookrew", "account.json"), map[string]any{
			"username": "drej", "deviceId": "dev-room-e2e", "kind": "desktop", "name": "Room E2E Mac",
			"privateKeyJwk": private, "publicKeyJwk": pub, "registry": registry,
			"session": map[string]any{"token": session, "exp": exp}, "unlock": nil, "fromTerminal": true,
			"lockAfterMs": 0, "claimedAt": time.Now().UnixMilli(), "workspacesReachable": false,
		})
	})
	return owner
}

// p6Sandbox is another account's sandbox for the room e2e: its api/room and
// api/room/cards as main's guest client asks them through the relay (the
// sandbox's own checks of the pass and the proof are not this test's; what it
// was asked, and with what, is kept).
type p6Sandbox struct {
	mu       sync.Mutex
	messages []map[string]any
	note     string
	asked    []string
	bearer   []string
	proofs   []string
}

const p6SandboxOwner, p6SandboxID = "mira", "5c0ffee0-1234-4abc-9def-0123456789ab"

func newP6Sandbox(t *testing.T) (*p6Sandbox, string) {
	sb := &p6Sandbox{note: "- final copy review\n- press list (sol)\n- ship at 10:00", messages: []map[string]any{
		{"id": 1, "at": 1764633600000, "author": map[string]any{"username": "mira", "role": "owner"}, "text": "Morning! The launch checklist is in the note on the right."},
		{"id": 2, "at": 1764633660000, "author": map[string]any{"username": "sol", "role": "guest"}, "text": "I'll take the press list."},
	}}
	png, _ := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p2-tile-still.png"))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sb.mu.Lock()
		sb.asked = append(sb.asked, r.Method+" "+r.URL.Path)
		sb.bearer = append(sb.bearer, r.Header.Get("authorization"))
		sb.proofs = append(sb.proofs, r.Header.Get("x-cookrew-guest-proof"))
		sb.mu.Unlock()
		w.Header().Set("content-type", "application/json")
		say := func(v any) { json.NewEncoder(w).Encode(v) }
		switch {
		// The room's canvas, as the sandbox's door answers a member's read of it (room/routes.ts · memberViewOf).
		case r.URL.Path == "/api/workspace":
			say(map[string]any{"id": "w-launch", "name": "Launch Plan", "dirs": []string{}, "edges": []any{}, "nodes": []map[string]any{
				{"kind": "terminal", "id": "lp-agent", "name": "Planner", "position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 600, "height": 400}},
			}})
		case r.URL.Path == "/api/workspaces":
			say(map[string]any{"activeId": "w-launch", "workspaces": []map[string]any{{"id": "w-launch", "name": "Launch Plan"}}})
		case r.URL.Path == "/api/room":
			say(map[string]any{"owner": "mira", "workspace": "Launch Plan", "state": "open", "present": []string{"mira"}, "cardId": "lp-agent",
				"agent":   map[string]any{"name": "Planner", "status": "idle"},
				"members": []map[string]any{{"username": "mira", "role": "owner"}, {"username": "drej", "role": "guest"}, {"username": "sol", "role": "guest"}}})
		case r.URL.Path == "/api/room/messages" && r.Method == "POST":
			var in struct{ Text string }
			json.NewDecoder(r.Body).Decode(&in)
			sb.mu.Lock()
			one := map[string]any{"id": len(sb.messages) + 1, "at": time.Now().UnixMilli(), "author": map[string]any{"username": "drej", "role": "guest"}, "text": in.Text}
			sb.messages = append(sb.messages, one)
			sb.mu.Unlock()
			say(map[string]any{"message": one})
		case r.URL.Path == "/api/room/messages":
			after, _ := strconv.Atoi(r.URL.Query().Get("after"))
			sb.mu.Lock()
			var out []map[string]any
			for _, m := range sb.messages {
				if m["id"].(int) > after {
					out = append(out, m)
				}
			}
			sb.mu.Unlock()
			say(map[string]any{"messages": out})
		case r.URL.Path == "/api/room/stream":
			w.Header().Set("content-type", "text/event-stream")
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case r.URL.Path == "/api/room/cards":
			say(map[string]any{"workspace": "Launch Plan", "cards": []map[string]any{
				{"kind": "agent", "id": "lp-agent", "name": "Planner", "status": "idle"},
				{"kind": "browser", "id": "lp-browser", "name": "Release notes", "url": "https://notes.example/release-notes.html", "title": "Release notes", "creator": "mira", "operable": false},
				{"kind": "note", "id": "lp-note", "name": "Launch checklist", "lines": 3, "author": "mira"},
			}})
		case r.URL.Path == "/api/room/cards/lp-browser/thumb":
			say(map[string]any{"type": "image/png", "data": png, "version": 1})
		case r.URL.Path == "/api/room/cards/lp-note/note" && r.Method == "POST":
			var in struct{ Content string }
			json.NewDecoder(r.Body).Decode(&in)
			sb.mu.Lock()
			sb.note = in.Content
			sb.mu.Unlock()
			say(map[string]any{"id": "lp-note", "name": "Launch checklist", "content": in.Content, "author": "drej"})
		case r.URL.Path == "/api/room/cards/lp-note/note":
			sb.mu.Lock()
			say(map[string]any{"id": "lp-note", "name": "Launch checklist", "content": sb.note, "author": "mira"})
			sb.mu.Unlock()
		default:
			w.WriteHeader(404)
			fmt.Fprint(w, `{"error":"not_found"}`)
		}
	}))
	t.Cleanup(srv.Close)
	return sb, srv.URL
}

func (sb *p6Sandbox) seen() string {
	sb.mu.Lock()
	defer sb.mu.Unlock()
	return strings.Join(sb.asked, "\n")
}

// p6RoomDesk is this desktop, signed in as @drej, a member of @mira's sandbox's
// room on a local cookrew.dev whose relay reaches that sandbox.
func p6RoomDesk(t *testing.T, ctx context.Context) (*consoletest.Registry, *p6Sandbox, func(channel string, args ...any) map[string]any, *source.Owner) {
	t.Helper()
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../..")
	sb, sbURL := newP6Sandbox(t)
	reg := consoletest.NewRegistry(t)
	session, exp := "room-e2e-session", time.Now().Add(7*24*time.Hour).UnixMilli()
	now := time.Now().UnixMilli()
	reg.Mu.Lock()
	reg.Macs[p6SandboxID] = sbURL
	reg.Sessions[session] = consoletest.SessionRow{Username: "drej", DeviceID: "dev-room-e2e", Exp: exp}
	reg.Rooms = []map[string]any{{"id": "room-mira", "deviceId": p6SandboxID, "account": "mira", "workspace": "Launch Plan", "owner": "mira", "state": "open",
		"members":   []map[string]any{{"username": "drej", "role": "member"}, {"username": "sol", "role": "member"}},
		"createdAt": now - 3600_000, "endsAt": now + 3600_000, "lastMessageAt": now}}
	reg.Mu.Unlock()
	desk := signedInDesk(t, repo, 18683, reg.URL(), session, exp)
	invoke := func(channel string, args ...any) map[string]any {
		t.Helper()
		raw, err := desk.Link.Invoke(ctx, channel, args...)
		if err != nil {
			t.Fatalf("%s: %v", channel, err)
		}
		m, _ := raw.(map[string]any)
		return m
	}
	return reg, sb, invoke, desk
}

// TestRealCookrewdMemberRoom: the member's side of a room end to end at the
// owner link — the rooms list from the registry, the room and its lines down
// the relay with a guest pass, a line said, the cards, a browser's picture and
// a note read and written — as the native window asks them (chat:*, chat:card*).
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./app -run RealCookrewdMemberRoom -v
func TestRealCookrewdMemberRoom(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*testSlow*time.Second)
	defer cancel()
	reg, sb, invoke, _ := p6RoomDesk(t, ctx)

	rooms := invoke("chat:rooms")
	b, _ := json.Marshal(rooms)
	if rooms["ok"] != true || !strings.Contains(string(b), `"role":"member"`) || !strings.Contains(string(b), p6SandboxID) {
		t.Fatalf("chat:rooms: %s", b)
	}
	t.Cleanup(func() {
		if t.Failed() {
			reg.Mu.Lock()
			t.Logf("registry relayed %q, passes %q; the sandbox saw:\n%s", reg.Relayed, reg.GuestPasses, sb.seen())
			reg.Mu.Unlock()
		}
	})
	room := invoke("chat:room", p6SandboxID, 0)
	b, _ = json.Marshal(room)
	if room["ok"] != true || !strings.Contains(string(b), "launch checklist") || !strings.Contains(string(b), `"agentName":"Planner"`) {
		t.Fatalf("chat:room: %s", b)
	}
	said := invoke("chat:post", p6SandboxID, "Reading them now.")
	if said["ok"] != true {
		t.Fatalf("chat:post: %v", said)
	}
	cards := invoke("chat:cards", p6SandboxID)
	b, _ = json.Marshal(cards)
	if cards["ok"] != true || !strings.Contains(string(b), "Release notes") || !strings.Contains(string(b), "Launch checklist") {
		t.Fatalf("chat:cards: %s", b)
	}
	if thumb := invoke("chat:card-thumb", p6SandboxID, "lp-browser"); thumb["ok"] != true {
		t.Fatalf("chat:card-thumb: %v", thumb)
	}
	note := invoke("chat:card-note-write", p6SandboxID, "lp-note", "- final copy review\n- press list (sol)\n- ship at 10:00\n- drinks after")
	if note["ok"] != true {
		t.Fatalf("chat:card-note-write: %v", note)
	}
	if !strings.Contains(sb.note, "drinks after") {
		t.Fatalf("the note was not written at the sandbox: %q", sb.note)
	}
	reg.Mu.Lock()
	passes := strings.Join(reg.GuestPasses, " ")
	reg.Mu.Unlock()
	if !strings.Contains(passes, "drej→mira/"+p6SandboxID) {
		t.Fatalf("no guest pass minted: %q", passes)
	}
	seen := sb.seen()
	for _, want := range []string{"GET /api/room", "POST /api/room/messages", "GET /api/room/cards", "POST /api/room/cards/lp-note/note"} {
		if !strings.Contains(seen, want) {
			t.Fatalf("the sandbox was not asked %q:\n%s", want, seen)
		}
	}
	t.Logf("the sandbox was asked:\n%s", seen)
}

// TestRealCookrewdMemberRoomApp: the member's room drawn as the owner's app,
// end to end at the owner link — the native window's calls on main's room door
// (room-guest:fetch) go down the relay with this member's guest pass and device
// proof, the room's canvas comes back, and a key for its terminal never leaves.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./app -run RealCookrewdMemberRoomApp -v
func TestRealCookrewdMemberRoomApp(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*testSlow*time.Second)
	defer cancel()
	reg, sb, _, desk := p6RoomDesk(t, ctx)
	t.Cleanup(func() {
		if t.Failed() {
			reg.Mu.Lock()
			t.Logf("registry relayed %q; the sandbox saw:\n%s", reg.Relayed, sb.seen())
			reg.Mu.Unlock()
		}
	})
	client := api.NewConsole(func() string { return "" })
	client.HTTP = &http.Client{Transport: desk.RoomDoor()}
	client.Enter(api.Scope{Base: source.RoomBase(p6SandboxOwner, p6SandboxID)})
	var ws struct {
		Name  string `json:"name"`
		Nodes []struct{ ID, Name string }
	}
	if err := client.Get(ctx, "/api/workspace", &ws); err != nil {
		t.Fatalf("the room's canvas through the door: %v", err)
	}
	if ws.Name != "Launch Plan" || len(ws.Nodes) != 1 || ws.Nodes[0].Name != "Planner" {
		t.Fatalf("the room's canvas: %+v", ws)
	}
	// Each read carried this member's pass and a fresh proof of the device key.
	sb.mu.Lock()
	var bearer, proof string
	for i, asked := range sb.asked {
		if asked == "GET /api/workspace" {
			bearer, proof = sb.bearer[i], sb.proofs[i]
		}
	}
	sb.mu.Unlock()
	if !strings.HasPrefix(bearer, "Bearer ") || len(bearer) < 20 || strings.Count(proof, ".") != 2 {
		t.Fatalf("the read went without the member's pass or proof: %q %q", bearer, proof)
	}
	// A key, a resize, a file: refused at the door, the sandbox never asked.
	for _, call := range [][2]string{{"POST", "/api/terminal/lp-agent/raw"}, {"POST", "/api/terminal/lp-agent/resize"}, {"GET", "/api/files/raw?path=/etc/passwd"}} {
		err := client.Do(ctx, call[0], call[1], map[string]any{"data": "x"}, nil)
		var he *api.HTTPError
		if !errors.As(err, &he) || he.Status != http.StatusNotFound {
			t.Fatalf("%s %s through the door: %v", call[0], call[1], err)
		}
	}
	if seen := sb.seen(); strings.Contains(seen, "/raw") || strings.Contains(seen, "/resize") || strings.Contains(seen, "/files") {
		t.Fatalf("the sandbox was asked what the door refuses:\n%s", seen)
	}
	t.Logf("the sandbox was asked:\n%s", sb.seen())
}
