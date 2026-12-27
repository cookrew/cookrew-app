package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// What a device asks for: the opening, the pages and the tail light, a turn's steps whole.
func TestADeviceReadsAConversationLight(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		q := r.URL.Query()
		q.Del("boot") // every event stream's own (api.Client.Events)
		q.Del("route")
		asked = append(asked, r.URL.Path+"?"+q.Encode())
		mu.Unlock()
		if r.URL.Path == "/api/terminal/t1/stream/live" {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Write([]byte("event: tail\ndata: {}\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte("{}"))
	}))
	defer srv.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: srv.URL})
	r := &Remote{API: client}
	ctx := context.Background()
	r.StreamOpenWithWindow(ctx, "t1", "")
	r.StreamBlocks(ctx, "t1", Cursor{After: "u1", Limit: 20, Light: true})
	r.StreamBlocks(ctx, "t1", Cursor{After: "u1", Limit: 1})
	for _, light := range []bool{true, false} {
		live, stop := context.WithCancel(ctx)
		r.FollowTail(live, "t1", light, func(json.RawMessage) { stop() })
	}
	want := []string{
		"/api/terminal/t1/stream/open?light=1&window=1",
		"/api/terminal/t1/stream?after=u1&light=1&limit=20",
		"/api/terminal/t1/stream?after=u1&limit=1",
		"/api/terminal/t1/stream/live?grow=1&light=1",
		"/api/terminal/t1/stream/live?grow=1",
	}
	if !reflect.DeepEqual(asked, want) {
		t.Fatalf("asked %q, want %q", asked, want)
	}
}

// Asked with the tag of the opening held, a machine whose conversation did not move sends nothing.
func TestAnOpeningHeldIsNotSentAgain(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("etag") == `W/"one"` {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `W/"one"`)
		w.Write([]byte(`{"index":[]}`))
	}))
	defer srv.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: srv.URL})
	r := &Remote{API: client}
	first, err := r.StreamOpenWithWindow(context.Background(), "t1", "")
	if err != nil || first.Unchanged || first.Tag != `W/"one"` || string(first.Body) != `{"index":[]}` {
		t.Fatalf("first: %+v, %v", first, err)
	}
	again, err := r.StreamOpenWithWindow(context.Background(), "t1", first.Tag)
	if err != nil || !again.Unchanged || again.Tag != first.Tag || again.Body != nil {
		t.Fatalf("again: %+v, %v", again, err)
	}
}
