package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A PHONE KEEPS THE MAC'S PILE (owner 12-18): its loose words go through /api/loose, with who said them.
func TestRemoteLooseWordsOverTheAPI(t *testing.T) {
	var calls []string
	var bodies []map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		switch {
		case r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"loose":[{"id":1,"at":5,"text":"帮我处理一下这个issue","who":"anvztor"}],"taken":[]}`))
		case r.URL.Path == "/api/loose/take":
			_, _ = w.Write([]byte(`{"take":{"terminalId":"t-a","at":6,"texts":["帮我处理一下这个issue","看一下"],"who":["anvztor","drej"]},"dispatchId":"d1"}`))
		case r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"id":2,"at":6,"text":"最后导出报告","who":"drej"}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	var book LooseBook = &Remote{API: client}
	ctx := context.Background()

	pile, err := book.LooseList(ctx, "w 1")
	if err != nil || len(pile.Loose) != 1 || pile.Loose[0].Who != "anvztor" {
		t.Fatalf("list %+v, %v", pile, err)
	}
	if w, err := book.LooseAdd(ctx, "w 1", "最后导出报告", "drej"); err != nil || w.Who != "drej" {
		t.Fatalf("add %+v, %v", w, err)
	}
	take, err := book.LooseTake(ctx, "t-a", "看一下", "drej")
	if err != nil || take.Line(0) != "anvztor: 帮我处理一下这个issue" || take.Line(1) != "drej: 看一下" {
		t.Fatalf("take %+v, %v", take, err)
	}
	if err := book.LooseDrop(ctx, "w 1", 2); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/loose?workspace=w+1", "POST /api/loose", "POST /api/loose/take", "DELETE /api/loose/2?workspace=w+1"}
	for i, c := range want {
		if i >= len(calls) || calls[i] != c {
			t.Fatalf("calls %v, want %v", calls, want)
		}
	}
	if bodies[1]["who"] != "drej" || bodies[1]["workspace"] != "w 1" || bodies[2]["terminalId"] != "t-a" || bodies[2]["who"] != "drej" {
		t.Fatalf("bodies %v", bodies)
	}
}

// A ROOM MEMBER SHARES THE SANDBOX'S ACTIVE BOARD (owner 12-20): its words go through the room's
// message route, the one a member's pass opens, and never name a speaker (the room's door does).
func TestRoomMemberLooseWordsOverTheRoomRoute(t *testing.T) {
	var calls []string
	var bodies []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		switch {
		case r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"loose":[{"id":1,"at":5,"text":"你们在干嘛","who":"anvztor"}],"taken":[]}`))
		case body["loose"] == "take":
			_, _ = w.Write([]byte(`{"take":{"terminalId":"t-a","at":6,"texts":["你们在干嘛","看一下"],"who":["anvztor","tutu365"]},"dispatchId":"d1","queued":true}`))
		case body["loose"] == "add":
			_, _ = w.Write([]byte(`{"word":{"id":2,"at":6,"text":"我也看看","who":"tutu365"}}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	var book LooseBook = &Remote{API: client, RoomLoose: true}
	ctx := context.Background()

	if pile, err := book.LooseList(ctx, "w1"); err != nil || len(pile.Loose) != 1 || pile.Loose[0].Who != "anvztor" {
		t.Fatalf("list %+v, %v", pile, err)
	}
	if w, err := book.LooseAdd(ctx, "w1", "我也看看", "tutu365"); err != nil || w.ID != 2 || w.Who != "tutu365" {
		t.Fatalf("add %+v, %v", w, err)
	}
	if take, err := book.LooseTake(ctx, "t-a", "看一下", "tutu365"); err != nil || take.Line(0) != "anvztor: 你们在干嘛" || !take.Queued {
		t.Fatalf("take %+v, %v", take, err)
	}
	if err := book.LooseDrop(ctx, "w1", 2); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/room/messages?loose=1", "POST /api/room/messages", "POST /api/room/messages", "POST /api/room/messages"}
	for i, c := range want {
		if i >= len(calls) || calls[i] != c {
			t.Fatalf("calls %v, want %v", calls, want)
		}
	}
	if bodies[1]["text"] != "我也看看" || bodies[2]["terminalId"] != "t-a" || bodies[2]["text"] != "看一下" || bodies[3]["loose"] != "drop" || bodies[3]["id"] != float64(2) {
		t.Fatalf("bodies %v", bodies)
	}
	for _, b := range bodies {
		if _, named := b["who"]; named {
			t.Fatalf("a member's body names its speaker: %v", b)
		}
	}
}

// A ROOM MEMBER ANSWERS A MENU AND STOPS A TURN THROUGH THE ROOM'S ROUTE (L446), never /api/terminal.
func TestRoomMemberMenuAndStopOverTheRoomRoute(t *testing.T) {
	var calls []string
	var bodies []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client, RoomLoose: true}
	ctx := context.Background()
	res, err := remote.AnswerMenu(ctx, "t-a", MenuAnswer{Menu: "m-1", Act: map[string]any{"kind": "row", "index": 0}, Label: "Yes"})
	if err != nil || !res.OK {
		t.Fatalf("menu %+v, %v", res, err)
	}
	if _, err := remote.RoomStop(ctx, "t-a"); err != nil {
		t.Fatal(err)
	}
	for _, c := range calls {
		if c != "POST /api/room/messages" {
			t.Fatalf("calls %v", calls)
		}
	}
	if bodies[0]["loose"] != "menu" || bodies[0]["terminalId"] != "t-a" || bodies[0]["label"] != "Yes" || bodies[1]["loose"] != "stop" {
		t.Fatalf("bodies %v", bodies)
	}
	if _, err := (&Remote{API: client}).RoomStop(ctx, "t-a"); err == nil {
		t.Fatal("an owner's source sent a room stop")
	}
}

// The owner's own phone, or another machine of the account, stops a turn by the route a watch has,
// and a refusal that is an answer comes back as one.
func TestRemoteStopTurn(t *testing.T) {
	var got string
	status, body := 200, ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Method + " " + r.URL.Path
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}
	for _, tc := range []struct {
		status int
		body   string
		want   StopAnswer
	}{
		{200, `{"ok":true,"stop":"stopped"}`, Stopped},
		{200, `{"ok":true,"stop":"unknown"}`, StopUnknown},
		{200, `{"ok":true}`, StopUnknown},
		{409, `{"error":"Still running: it did not take the stop. Press Stop again."}`, StillRunning},
		{404, `{"error":"Terminal not running"}`, NotRunning},
	} {
		status, body = tc.status, tc.body
		answer, err := remote.StopTurn(context.Background(), "t-a")
		if err != nil || answer != tc.want || got != "POST /api/watch/card/t-a/stop" {
			t.Errorf("%d %s: %q, %v, by %s", tc.status, tc.body, answer, err, got)
		}
	}
	for _, refused := range []struct {
		status int
		body   string
	}{{500, `{"error":"no"}`}, {404, `{"error":"Not in this workspace"}`}, {404, `Not found`}} {
		status, body = refused.status, refused.body
		if answer, err := remote.StopTurn(context.Background(), "t-a"); err == nil {
			t.Errorf("%d %s was answered %q", status, body, answer)
		}
	}
}
