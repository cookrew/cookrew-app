package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// fakeRoomMaker is the sandbox's room message route as a member's app meets it: it keeps each body,
// and answers the next one with status and reply.
type fakeRoomMaker struct {
	mu     sync.Mutex
	bodies []map[string]any
	status int
	reply  string
}

func (f *fakeRoomMaker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/api/room/messages" {
		http.NotFound(w, r)
		return
	}
	var body map[string]any
	json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	f.bodies = append(f.bodies, body)
	status, reply := f.status, f.reply
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write([]byte(reply))
}

func memberMakeStore(t *testing.T, f *fakeRoomMaker) (*Store, chan func()) {
	t.Helper()
	server := httptest.NewServer(f)
	t.Cleanup(server.Close)
	client := api.NewConsole(func() string { return "" })
	client.Enter(api.Scope{Base: server.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	updates := make(chan func(), 16)
	s := &Store{src: &source.Remote{API: client, RoomLoose: true}, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.member = &roomMember{owner: "anvztor"}
	return s, updates
}

func waitIdle(t *testing.T, s *Store, updates chan func()) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for s.pr.busy {
		select {
		case fn := <-updates:
			fn()
		case <-deadline:
			t.Fatal("the make never answered")
		}
	}
}

// Owner 12-20: a member's "@" → NEW AGENT → harness makes the agent in the room, as the room's make op.
func TestMemberNewAgentIsARoomMake(t *testing.T) {
	f := &fakeRoomMaker{status: http.StatusCreated, reply: `{"id":"t-made","name":"Bug hunt","madeBy":"tutu365"}`}
	s, updates := memberMakeStore(t, f)
	if got := s.promptHarnesses(); len(got) != 2 || got[0] != "Claude Code" || got[1] != "Codex" {
		t.Fatalf("a member was offered %v, not the sandbox's harnesses", got)
	}
	s.pickNewHarness("Codex", nil)
	*s.promptDraft("") = "帮我查一下登录的 bug"
	s.promptSubmit("", nil)
	waitIdle(t, s, updates)
	if len(f.bodies) != 1 {
		t.Fatalf("the room heard %d bodies", len(f.bodies))
	}
	body := f.bodies[0]
	if body["make"] != "agent" || body["preset"] != "Codex" || body["text"] != "帮我查一下登录的 bug" {
		t.Fatalf("the make said %v", body)
	}
	if _, said := body["madeBy"]; said {
		t.Fatal("the app named the maker: the room's door says who")
	}
	if s.pr.err != "" || s.pr.newPick || s.pr.standIn != "t-made" {
		t.Fatalf("after the make: err %q, pick %v, box on %q", s.pr.err, s.pr.newPick, s.pr.standIn)
	}
}

// At the sandbox's ceiling the member is told the number, and the words stay in the box.
func TestMemberNewAgentAtTheCeilingSaysTheNumber(t *testing.T) {
	f := &fakeRoomMaker{status: http.StatusConflict, reply: `{"error":"agents_full","most":5}`}
	s, updates := memberMakeStore(t, f)
	s.pickNewHarness("Claude Code", nil)
	*s.promptDraft("") = "one more"
	s.promptSubmit("", nil)
	waitIdle(t, s, updates)
	if s.pr.err != roomAgentsFull || s.pr.err == "" {
		t.Fatalf("the refusal said %q", s.pr.err)
	}
	if *s.draftOf(newDraftKey) != "one more" {
		t.Fatalf("the words left the box: %q", *s.draftOf(newDraftKey))
	}
}

func TestMadeByWords(t *testing.T) {
	if madeByWords(FleetAgent{MadeBy: "tutu365"}) != "by @tutu365" || madeByWords(FleetAgent{}) != "" {
		t.Fatal("made-by words")
	}
	if joinMeta("working", "by @x") != "working · by @x" || joinMeta("", "by @x") != "by @x" || joinMeta("idle", "") != "idle" {
		t.Fatal("joinMeta")
	}
}

// QA 0.8.195: the room answers "making" and the next answer is lost on the way; the app asks again
// with the same request id until the agent is made, and makes nothing twice.
func TestMemberNewAgentAsksUntilMade(t *testing.T) {
	var mu sync.Mutex
	var ids []any
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		calls++
		n := calls
		ids = append(ids, body["requestId"])
		mu.Unlock()
		switch n {
		case 1:
			w.WriteHeader(http.StatusAccepted)
			w.Write([]byte(`{"making":true}`))
		case 2:
			// The connection dies before any answer.
			conn, _, _ := w.(http.Hijacker).Hijack()
			conn.Close()
		default:
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"id":"t-made","name":"Pong New","madeBy":"qa-b"}`))
		}
	}))
	t.Cleanup(server.Close)
	client := api.NewConsole(func() string { return "" })
	client.Enter(api.Scope{Base: server.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	updates := make(chan func(), 16)
	s := &Store{src: &source.Remote{API: client, RoomLoose: true}, ctx: ctx, update: func(fn func()) { updates <- fn }}
	s.member = &roomMember{owner: "anvztor"}
	s.pickNewHarness("Claude Code", nil)
	*s.promptDraft("") = "只回复 PONG-NEW-B4"
	s.promptSubmit("", nil)
	// Enter again while it is on its way says nothing a second time.
	s.promptSubmit("", nil)
	deadline := time.After(15 * time.Second)
	for s.pr.busy {
		select {
		case fn := <-updates:
			fn()
		case <-deadline:
			t.Fatal("the make never answered")
		}
	}
	if s.pr.err != "" || s.pr.standIn != "t-made" || s.pr.newPick {
		t.Fatalf("after the make: err %q, box on %q, pick %v", s.pr.err, s.pr.standIn, s.pr.newPick)
	}
	if len(ids) != 3 || ids[0] == nil || ids[0] == "" || ids[1] != ids[0] || ids[2] != ids[0] {
		t.Fatalf("the asks named %v", ids)
	}
	if s.member.makeID != "" {
		t.Fatal("a made agent's request id was kept for the next words")
	}
}

// A make the app gave up on keeps its words, its pick and its id: sent again, it reaches the same make.
func TestMemberMakeIDHoldsForTheSameWords(t *testing.T) {
	s := &Store{member: &roomMember{owner: "anvztor"}}
	a := s.memberMakeID("Codex", "看一下登录")
	if a == "" || s.memberMakeID("Codex", "看一下登录") != a {
		t.Fatal("the same words on the same harness got a new id")
	}
	if s.memberMakeID("Codex", "别的") == a || s.memberMakeID("Claude Code", "别的") == s.memberMakeID("Codex", "别的") {
		t.Fatal("other words or another harness kept the id")
	}
}
