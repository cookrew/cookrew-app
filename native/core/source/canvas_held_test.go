package source

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// canvasMac is a machine with one document, its streams cut by the test.
type canvasMac struct {
	mu    sync.Mutex
	n     int
	old   bool // from before tags
	dials []string
	cut   chan struct{}
	sent  int // documents sent on a stream
}

func (m *canvasMac) doc() string {
	if m.old {
		return fmt.Sprintf(`{"name":"v%d","nodes":[]}`, m.n)
	}
	return fmt.Sprintf(`{"tag":"run.%d","name":"v%d","nodes":[]}`, m.n, m.n)
}

func (m *canvasMac) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	doc, cut := m.doc(), m.cut
	if r.URL.Path != "/api/events" {
		m.mu.Unlock()
		if r.URL.Path == "/api/workspace" {
			fmt.Fprint(w, doc)
			return
		}
		http.NotFound(w, r)
		return
	}
	q := r.URL.Query()
	m.dials = append(m.dials, q.Get("have"))
	sends := q.Get("boot") == "" && (m.old || q.Get("have") != fmt.Sprintf("run.%d", m.n))
	if sends {
		m.sent++
	}
	m.mu.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	if sends {
		fmt.Fprintf(w, "event: workspace\ndata: %s\n\n", doc)
	}
	fmt.Fprint(w, "event: hb\ndata: 1\n\n")
	w.(http.Flusher).Flush()
	select {
	case <-cut:
	case <-r.Context().Done():
	}
}

// again changes the document so many times and cuts the streams.
func (m *canvasMac) again(changes int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.n += changes
	close(m.cut)
	m.cut = make(chan struct{})
}

func followCanvas(t *testing.T, mac *canvasMac) (r *Remote, names func() []string, wait func(string, func() bool)) {
	server := httptest.NewServer(mac)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); server.CloseClientConnections(); server.Close() })
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	r = &Remote{API: client}
	var mu sync.Mutex
	var heard []string
	go r.Follow(ctx, func(c Change) {
		if c.Kind == WorkspaceChanged {
			var doc struct{ Name string }
			json.Unmarshal(c.Payload, &doc)
			mu.Lock()
			heard = append(heard, doc.Name)
			mu.Unlock()
		}
	})
	names = func() []string { mu.Lock(); defer mu.Unlock(); return slices.Clone(heard) }
	wait = func(what string, ok func() bool) {
		t.Helper()
		for i := 0; i < 1000 && !ok(); i++ {
			time.Sleep(5 * time.Millisecond)
		}
		if !ok() {
			mac.mu.Lock()
			defer mac.mu.Unlock()
			t.Fatalf("%s: heard %v, dialled with %q, %d sent", what, names(), mac.dials, mac.sent)
		}
	}
	return r, names, wait
}

func (m *canvasMac) dialled() (int, string, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.dials) == 0 {
		return 0, "", m.sent
	}
	return len(m.dials), m.dials[len(m.dials)-1], m.sent
}

// A stream that comes back says the document it holds and is sent none that is the same; the app is
// told the one held all the same. A changed one is sent, and is the one held from then on.
func TestAStreamThatComesBackSaysTheDocumentItHolds(t *testing.T) {
	mac := &canvasMac{n: 1, cut: make(chan struct{})}
	r, names, wait := followCanvas(t, mac)
	wait("the first dial", func() bool { n, _, _ := mac.dialled(); return n == 1 })
	if _, err := r.Workspace(context.Background()); err != nil {
		t.Fatal(err)
	}
	mac.again(0)
	wait("back with nothing changed", func() bool { return slices.Equal(names(), []string{"v1"}) })
	if n, have, sent := mac.dialled(); n != 2 || have != "run.1" || sent != 0 {
		t.Fatalf("dial %d said %q and %d documents were sent", n, have, sent)
	}
	mac.again(3)
	wait("back with a change", func() bool { got := names(); return len(got) > 0 && got[len(got)-1] == "v4" })
	mac.again(0)
	wait("back again", func() bool { n, have, sent := mac.dialled(); return n == 4 && have == "run.4" && sent == 1 })
}

// A machine from before this is dialled as ever: it is told nothing it has not said, and sends its document.
func TestAnOlderMachineSendsItsDocumentAtEveryReturn(t *testing.T) {
	mac := &canvasMac{n: 1, old: true, cut: make(chan struct{})}
	r, names, wait := followCanvas(t, mac)
	wait("the first dial", func() bool { n, _, _ := mac.dialled(); return n == 1 })
	if _, err := r.Workspace(context.Background()); err != nil {
		t.Fatal(err)
	}
	mac.again(0)
	wait("back", func() bool { return slices.Equal(names(), []string{"v1"}) })
	if _, have, sent := mac.dialled(); have != "" || sent != 1 {
		t.Fatalf("said %q, %d sent", have, sent)
	}
}

// A read of the document that ends after the stream brought another is not what is held.
func TestAReadTheStreamOvertookIsNotHeld(t *testing.T) {
	var h heldCanvas
	keep := h.reading()
	h.streamed(json.RawMessage(`{"tag":"run.5"}`))
	keep(json.RawMessage(`{"tag":"run.4"}`))
	if q := h.query(true); !strings.HasSuffix(q, "have=run.5") {
		t.Fatalf("it says %q", q)
	}
	// Back at a workspace seen before: its document is older, and is the one held.
	h.reading()(json.RawMessage(`{"tag":"run.2"}`))
	if q := h.query(true); !strings.HasSuffix(q, "have=run.2") {
		t.Fatalf("after a switch back it says %q", q)
	}
	if h.query(false) != canvasAsk || h.spared(api.Live) != nil {
		t.Fatal("a first dial says what it holds")
	}
}

// A room member's app asks the exact routes its door knows (room-guest-routes.ts): no word more.
func TestAMemberAsksThePlainRoutes(t *testing.T) {
	client := api.NewConsole(nil)
	client.NoRouteSchema = true
	r := &Remote{API: client}
	r.canvas.streamed(json.RawMessage(`{"tag":"run.5"}`))
	if r.canvasPath() != "/api/workspace" || r.canvasQuery(true) != "" || r.canvas.spared(api.Live) != nil {
		t.Fatalf("it asks %q and %q", r.canvasPath(), r.canvasQuery(true))
	}
}

func TestFleetQueryHoldsTheAppliedMark(t *testing.T) {
	r := &Remote{API: api.NewConsole(nil)}
	r.HoldFleet("run.7", "tag-1")
	if got := r.fleetQuery(false); got != "fleet=1&parts=1&have=tag-1" {
		t.Fatalf("fleet query = %q", got)
	}
	r.HoldFleet("run.7", "")
	if got := r.fleetQuery(false); got != "fleet=1&parts=1&have=run.7" {
		t.Fatalf("fleet mark query = %q", got)
	}
}
