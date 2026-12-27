package source

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A room member's app reaches what was handed to it through the room's door
// (src/main/room/room-artifacts.ts), never the owner's own routes.
func TestARoomMemberAsksTheRoomForArtifacts(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.Method+" "+strings.TrimPrefix(r.URL.RequestURI(), "/room"))
		mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/file") {
			io.WriteString(w, "bytes")
			return
		}
		io.WriteString(w, "{}")
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/room"})
	r := &Remote{API: client, RoomLoose: true}
	ctx := context.Background()
	if _, err := r.Handoffs(ctx); err != nil {
		t.Fatal(err)
	}
	if err := r.HandBack(ctx, "c1", "done"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeskDetail(ctx, "c1"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeskComment(ctx, "c1", map[string]any{"body": "x"}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.DeskReply(ctx, "a_abcdef.t1234", "y"); err != nil {
		t.Fatal(err)
	}
	if part, err := r.PullFile(ctx, "c1", "", 0); err != nil {
		t.Fatal(err)
	} else {
		part.Body.Close()
	}
	if _, err := r.DeskAskRead(ctx, "c1"); err == nil {
		t.Fatal("a member asked the agent to read")
	}
	if _, err := r.DeskView(ctx, "c1", 1); err == nil {
		t.Fatal("a member switched the shown version")
	}
	want := []string{
		"GET /api/room/handoffs",
		"POST /api/room/handoffs/c1/handback",
		"GET /api/room/artifacts/c1",
		"POST /api/room/artifacts/c1/threads",
		"POST /api/room/artifacts/threads/a_abcdef.t1234/posts",
		"GET /api/room/artifacts/c1/file?stream=1",
	}
	if strings.Join(asked, "\n") != strings.Join(want, "\n") {
		t.Fatalf("asked:\n%s", strings.Join(asked, "\n"))
	}
}
