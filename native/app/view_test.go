package app

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func TestConsoleWorkspaceFlow(t *testing.T) {
	streams := make(chan string, 10)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seat := r.URL.Query().Get("seat")
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/m/test/api/workspace":
			if seat == "two" {
				fmt.Fprint(w, `{"name":"Playground","nodes":[{"id":"note","name":"Notes","kind":"note"}]}`)
				return
			}
			fmt.Fprint(w, `{"name":"Cookrew Dev","nodes":[]}`)
		case "/api/m/test/api/workspaces":
			fmt.Fprint(w, testList("one", ""))
		case "/api/m/test/api/skin":
			fmt.Fprint(w, `{"skin":"ink"}`)
		case "/api/m/test/api/workspaces/switch":
			body, _ := io.ReadAll(r.Body)
			if r.Method != http.MethodPost || string(body) != `{"id":"two"}` {
				t.Errorf("unexpected switch request: %s %s", r.Method, body)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			fmt.Fprint(w, testList("two", "two"))
		case "/api/m/test/api/events":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, ": ready\n\n")
			w.(http.Flusher).Flush()
			streams <- seat
			<-r.Context().Done()
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	updates := make(chan func(), 16)
	s := &Store{}
	s.Run(ctx, &source.Remote{API: client}, func(fn func()) { updates <- fn })
	wait := func(ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-ctx.Done():
				t.Fatalf("waiting for view: %s", s.Err)
			}
		}
	}
	waitSeat := func(want string) {
		t.Helper()
		select {
		case got := <-streams:
			if got != want {
				t.Fatalf("stream seat %q, want %q", got, want)
			}
		case <-ctx.Done():
			t.Fatalf("waiting for stream seat %q", want)
		}
	}
	wait(func() bool { return s.Workspace != nil && len(s.List.Workspaces) == 2 && s.Link == "live" })
	waitSeat("")
	view := ui.NewTester(s.View, 720, 460)
	if err := view.Click("Playground"); err != nil {
		t.Fatal(err)
	}
	wait(func() bool { return s.inBoard })
	waitSeat("two")
	view = ui.NewTester(s.View, 720, 460)
	if s.List.ActiveID != "two" || !view.HasText("Playground") || !view.HasText("Notes") {
		t.Fatalf("workspace after switch: %v, active %q", view.Texts(), s.List.ActiveID)
	}
	if err := view.Click("Workspaces"); err != nil {
		t.Fatal(err)
	}
	view = ui.NewTester(s.View, 720, 460)
	if s.inBoard || !view.HasText("Current") || !view.HasText("Cookrew Dev") {
		t.Fatalf("workspace list after back: %v", view.Texts())
	}
}

func testList(active, seat string) string {
	return fmt.Sprintf(`{"activeId":%q,"seat":%q,"workspaces":[{"id":"one","name":"Cookrew Dev"},{"id":"two","name":"Playground"}]}`, active, seat)
}
