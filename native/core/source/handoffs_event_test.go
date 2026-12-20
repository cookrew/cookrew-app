package source

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The owner's open browser handoffs ride the stream (mobile-api.ts ·
// send("handoffs", list)): each list reaches the app as a HandoffsChanged, as sent.
func TestStreamCarriesTheHandoffs(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/api/events") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: handoffs\ndata: [{\"cardId\":\"c1\",\"reason\":\"Sign in to GitHub\",\"agentName\":\"a\",\"cardName\":\"GitHub\"}]\n\nevent: handoffs\ndata: []\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	got := make(chan int, 8)
	go (&Remote{API: client}).Follow(ctx, func(c Change) {
		if c.Kind == HandoffsChanged {
			var list []struct{ CardID string }
			json.Unmarshal(c.Payload, &list)
			got <- len(list)
		}
	})
	for _, want := range []int{1, 0} {
		select {
		case n := <-got:
			if n != want {
				t.Fatalf("%d handoffs, want %d", n, want)
			}
		case <-ctx.Done():
			t.Fatalf("no list of %d handoffs", want)
		}
	}
}

// The desktop's own window hears the list on browser:handoffs, as a phone's stream does.
func TestOwnerHearsTheHandoffs(t *testing.T) {
	o := NewOwner()
	got := make(chan int, 1)
	o.listeners = append(o.listeners, func(c Change) {
		if c.Kind == HandoffsChanged {
			var list []struct{ CardID string }
			json.Unmarshal(c.Payload, &list)
			got <- len(list)
		}
	})
	o.Dispatch("browser:handoffs", []any{[]any{map[string]any{"cardId": "c1", "reason": "Sign in"}}})
	select {
	case n := <-got:
		if n != 1 {
			t.Fatalf("%d handoffs, want 1", n)
		}
	default:
		t.Fatal("browser:handoffs did not reach the app")
	}
}

// A phone hands a card back on the machine's owner route, with the outcome.
func TestRemoteHandsACardBack(t *testing.T) {
	asked := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Outcome string }
		json.NewDecoder(r.Body).Decode(&body)
		asked <- r.Method + " " + r.URL.Path + " " + body.Outcome
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := (&Remote{API: client}).HandBack(ctx, "c 1", "done"); err != nil {
		t.Fatal(err)
	}
	if got := <-asked; !strings.HasSuffix(got, "/api/browser/c%201/handback done") && !strings.HasSuffix(got, "/api/browser/c 1/handback done") {
		t.Fatalf("asked %q", got)
	}
}
