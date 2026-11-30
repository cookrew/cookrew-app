package app

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func loadFixture(t *testing.T) Fixture {
	t.Helper()
	b, err := os.ReadFile("testdata/fleet.json")
	if err != nil {
		t.Fatal(err)
	}
	var f Fixture
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// The console's flow over the relay, on the demo cast: the tiles, a tile's
// agents door (the page takes a seat; the desktop's focus does not move),
// the crew, and back to the tiles from the dock.
func TestConsoleZoomFlow(t *testing.T) {
	fx := loadFixture(t)
	snap := fx.Machines[0].Snapshot
	docs := snap.Workspaces[1]
	streams := make(chan string, 16)
	switched := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seat := r.URL.Query().Get("seat")
		path := strings.TrimPrefix(r.URL.Path, "/api/m/test")
		w.Header().Set("Content-Type", "application/json")
		switch path {
		case "/api/workspace":
			if seat == docs.ID {
				fmt.Fprint(w, `{"name":"Docs Site","dir":"~/docs-site","nodes":[],"connections":[]}`)
				return
			}
			w.Write(fx.Canvas)
		case "/api/workspaces":
			fmt.Fprintf(w, `{"activeId":%q,"workspaces":[{"id":%q,"name":"Release Room"},{"id":%q,"name":"Docs Site"}]}`, snap.Workspaces[0].ID, snap.Workspaces[0].ID, docs.ID)
		case "/api/skin":
			fmt.Fprint(w, `{"skin":"ink"}`)
		case "/api/fleet/gauges":
			json.NewEncoder(w).Encode(fx.Machines[0].Gauges)
		case "/api/workspaces/switch":
			body, _ := io.ReadAll(r.Body)
			switched <- string(body)
			fmt.Fprintf(w, `{"activeId":%q,"seat":%q,"workspaces":[{"id":%q,"name":"Release Room"},{"id":%q,"name":"Docs Site"}]}`, docs.ID, docs.ID, snap.Workspaces[0].ID, docs.ID)
		case "/api/fleet/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			b, _ := json.Marshal(map[string]any{"type": "snapshot", "snapshot": snap})
			fmt.Fprintf(w, "data: %s\n\n", b)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case "/api/events":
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

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL + "/api/m/test"})
	updates := make(chan func(), 64)
	s := &Store{}
	s.Run(ctx, &source.Remote{API: client}, func(fn func()) { updates <- fn })
	wait := func(what string, ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-ctx.Done():
				t.Fatalf("waiting for %s (err %q)", what, s.Err)
			}
		}
	}
	wait("the fleet", func() bool { return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil })

	view := ui.NewTester(s.View, 1180, 760)
	for _, want := range []string{"Studio Mac", "Release Room", "Docs Site", "iPhone 17 Pro", "no artifacts", "WORKSPACES"} {
		if !view.HasText(want) {
			t.Errorf("tiles: missing %q in %q", want, view.Texts())
		}
	}
	if err := view.Click("Open Docs Site agents"); err != nil {
		t.Fatal(err)
	}
	select {
	case body := <-switched:
		if body != fmt.Sprintf(`{"id":%q}`, docs.ID) {
			t.Fatalf("switch %s", body)
		}
	case <-ctx.Done():
		t.Fatal("no switch")
	}
	wait("the seat", func() bool { return s.List.ActiveID == docs.ID && !s.pending })
	view = ui.NewTester(s.View, 1180, 760)
	if s.stop != StopAgents || !view.HasText("Writer") || !view.HasText("Editor") || !view.HasText("DOCS SITE") {
		t.Fatalf("crew: stop %d, texts %q", s.stop, view.Texts())
	}
	if f := s.frontWorkspace(); f == nil || f.ID != docs.ID {
		t.Fatalf("front %+v", f)
	}
	// A face opens its card where it is; a press elsewhere only closes it.
	if err := view.Click("Writer, needs you"); err != nil {
		t.Fatal(err)
	}
	view = ui.NewTester(s.View, 1180, 760)
	if s.card != "ds-writer" || !view.HasText("Quick reply to Writer") || !view.HasText("NEEDS YOU") {
		t.Fatalf("card: %q open, texts %q", s.card, view.Texts())
	}
	view.ClickAt(1100, 400)
	if s.card != "" || s.stop != StopAgents {
		t.Fatalf("a press outside: card %q, stop %d", s.card, s.stop)
	}
	view = ui.NewTester(s.View, 1180, 760)
	if err := view.Click("workspaces"); err != nil {
		t.Fatal(err)
	}
	if s.stop != StopWorkspaces {
		t.Fatalf("stop %d after the dock", s.stop)
	}
}
