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

// The machine's stream says its build (mobile-api.ts · send("build", {id})): it reaches the
// page as a BuildChanged, the payload as sent.
func TestStreamSaysTheBuild(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/api/events") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: build\ndata: {\"id\":\"b1\"}\n\nevent: build\ndata: {\"id\":\"b2\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	got := make(chan string, 8)
	go (&Remote{API: client}).Follow(ctx, func(c Change) {
		if c.Kind == BuildChanged {
			var b struct{ ID string }
			json.Unmarshal(c.Payload, &b)
			got <- b.ID
		}
	})
	for _, want := range []string{"b1", "b2"} {
		select {
		case id := <-got:
			if id != want {
				t.Fatalf("build %q, want %q", id, want)
			}
		case <-ctx.Done():
			t.Fatalf("no build %q", want)
		}
	}
}
