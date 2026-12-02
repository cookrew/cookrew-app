package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestReadEvents(t *testing.T) {
	stream := ": hi\n\nevent: workspace\ndata: {\"a\":1}\n\ndata: line1\ndata: line2\nid: 7\n\nretry: 1500\nevent: x\n\n"
	var got []Event
	var retry int
	if err := readEvents(strings.NewReader(stream), func(e Event) { got = append(got, e) }, func(ms int) { retry = ms }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Name != "workspace" || string(got[0].Data) != `{"a":1}` ||
		got[1].Name != "message" || string(got[1].Data) != "line1\nline2" || got[1].ID != "7" || retry != 1500 {
		t.Fatalf("%+v retry=%d", got, retry)
	}
}

func TestURLScope(t *testing.T) {
	c := NewConsole(nil)
	if _, err := c.URL("/api/state"); err != ErrNoMachine {
		t.Fatalf("console without a machine: %v", err)
	}
	c.Enter(Scope{Base: "https://api.cookrew.dev/api/m/abc/", Slug: "team"})
	u, _ := c.URL("/api/state")
	if u != "https://api.cookrew.dev/api/m/abc/team/api/state" {
		t.Fatal(u)
	}
	if p := WithRouteSchema("/api/events?boot=1"); p != "/api/events?boot=1&route=2" {
		t.Fatal(p)
	}
}

func TestEventsBootThenReconnect(t *testing.T) {
	var mu sync.Mutex
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		n := len(queries)
		mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "retry: 10\nevent: workspace\ndata: {\"n\":%d}\n\n", n)
		// returning ends the stream: the client must reconnect
	}))
	defer srv.Close()

	c := NewConsole(func() string { return "tok" })
	c.Enter(Scope{Base: srv.URL})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var events []string
	var states []StreamState
	c.Events(ctx, StreamOptions{
		Path: "/api/events",
		OnEvent: func(e Event) {
			events = append(events, string(e.Data))
			if len(events) == 2 {
				cancel()
			}
		},
		OnState: func(s StreamState) { states = append(states, s) },
	})
	mu.Lock()
	defer mu.Unlock()
	if len(events) != 2 || events[1] != `{"n":2}` {
		t.Fatalf("events %v", events)
	}
	if !strings.HasPrefix(queries[0], "boot=") || !strings.HasSuffix(queries[0], "&route=2") || queries[1] != "route=2" {
		t.Fatalf("queries %v", queries)
	}
	if states[0] != Live || states[1] != Reconnecting || states[2] != Live {
		t.Fatalf("states %v", states)
	}
}

func TestEventsGiveUpOnUnauthorized(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }))
	defer srv.Close()
	c := NewConsole(nil)
	c.Enter(Scope{Base: srv.URL})
	var last StreamState
	done := make(chan struct{})
	go func() {
		c.Events(context.Background(), StreamOptions{Path: "/api/events", OnState: func(s StreamState) { last = s }})
		close(done)
	}()
	select {
	case <-done:
		if last != Failed {
			t.Fatal(last)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("kept retrying a 401")
	}
}
