package source

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The newest turns alone are asked for as the daemon's page of turns with a limit and no
// place (shared/turn.ts · pageTurns: the end of the ledger), and read with how many there are.
func TestRemoteListTurnTailAsksForTheEndOfTheLedger(t *testing.T) {
	var asked string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.Method + " " + r.URL.RequestURI()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"turns":[{"index":39,"prompt":"ask","reply":"answer","uuid":"u39","startedAt":1,"endedAt":2,"final":true},` +
			`{"index":40,"prompt":"again","reply":"","uuid":"u40","startedAt":3,"endedAt":0}],"total":40,"offset":38}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}
	tail, err := remote.ListTurnTail(t.Context(), "agent 1", 2)
	if err != nil {
		t.Fatal(err)
	}
	if asked != "GET /api/terminal/agent%201/turns?limit=2" {
		t.Fatalf("asked %q", asked)
	}
	if tail.Total != 40 || len(tail.Turns) != 2 || tail.Turns[0].UUID != "u39" || !tail.Turns[0].Final || tail.Turns[1].Index != 40 || tail.Turns[1].Final {
		t.Fatalf("read %+v", tail)
	}
}

// An agent with no turns answers an empty end, not an error.
func TestRemoteListTurnTailOfAnEmptyLedger(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"turns":[],"total":0,"offset":0}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	tail, err := (&Remote{API: client}).ListTurnTail(t.Context(), "a", 8)
	if err != nil || tail.Total != 0 || len(tail.Turns) != 0 {
		t.Fatalf("read %+v, %v", tail, err)
	}
}

func TestRemoteRevalidatesTurnTail(t *testing.T) {
	const tag = `W/"page"`
	calls := make(chan string, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls <- r.URL.Query().Get("limit") + " " + r.URL.Query().Get("etag")
		if r.URL.Query().Get("etag") == tag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", tag)
		_, _ = w.Write([]byte(`{"turns":[{"index":4,"reply":"Done"}],"total":4}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}
	fresh, err := remote.RevalidateTurnTail(t.Context(), "agent", 8, "")
	if err != nil || fresh.Tag != tag || fresh.Unchanged || fresh.Total != 4 || len(fresh.Turns) != 1 {
		t.Fatalf("first read: %+v, %v", fresh, err)
	}
	unchanged, err := remote.RevalidateTurnTail(t.Context(), "agent", 8, fresh.Tag)
	if err != nil || !unchanged.Unchanged || len(unchanged.Turns) != 0 {
		t.Fatalf("second read: %+v, %v", unchanged, err)
	}
	if first, second := <-calls, <-calls; first != "8 " || second != "8 "+tag {
		t.Fatalf("asked %q and %q", first, second)
	}
}
