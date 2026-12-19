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
