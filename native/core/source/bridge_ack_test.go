package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// stuckBridge takes each POST and answers it only when the test lets it.
type stuckBridge struct {
	mu    sync.Mutex
	posts []map[string]any
	let   chan struct{}
}

func (f *stuckBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Write([]byte(sse("id", map[string]any{"id": "s1", "v": 2, "acks": true})))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		return
	}
	var body map[string]any
	json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	f.posts = append(f.posts, body)
	f.mu.Unlock()
	select {
	case <-f.let:
	case <-r.Context().Done():
	}
	w.WriteHeader(204)
}

func (f *stuckBridge) seen() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.posts...)
}

// viaTransport is a transport that says what its requests ride.
type viaTransport struct {
	http.RoundTripper
	via string
}

func (v viaTransport) ViaOf(string) string { return v.via }

func stuckLine(t *testing.T, via string) (*stuckBridge, CastLine) {
	t.Helper()
	f := &stuckBridge{let: make(chan struct{}, 64)}
	srv := httptest.NewServer(f)
	c := api.NewConsole(nil)
	c.HTTP = &http.Client{Transport: viaTransport{http.DefaultTransport, via}}
	c.Enter(api.Scope{Base: srv.URL})
	opened := make(chan struct{})
	line := (&Remote{API: c}).OpenCast("b", CastHandlers{OnOpen: func() { close(opened) }})
	t.Cleanup(func() { line.Close(); srv.CloseClientConnections(); srv.Close() })
	<-opened
	return f, line
}

func onlyV(p map[string]any, n int) bool { return len(p) == 1 && p["v"] == float64(n) }

// Every POST is busy with input and a chunk is acknowledged: one more goes, with nothing else in it.
func TestAnAcknowledgementDoesNotWaitBehindInput(t *testing.T) {
	f, line := stuckLine(t, "")
	for i := range bridgeUpInFlight {
		line.Send(map[string]any{"t": "key", "key": "a", "code": string(rune('a' + i))})
		waitFor(t, "the input's POST", func() bool { return len(f.seen()) == i+1 })
	}
	line.Send(map[string]any{"t": "key", "key": "z", "code": "waits"})
	line.Send(map[string]any{"t": "vack", "n": 9})
	waitFor(t, "the acknowledgement's POST", func() bool { return len(f.seen()) == bridgeUpInFlight+1 })
	if last := f.seen()[bridgeUpInFlight]; !onlyV(last, 9) {
		t.Fatalf("past the limit went %v", last)
	}
	// One such at a time; the newest rides the next POST that goes anyway.
	line.Send(map[string]any{"t": "vack", "n": 10})
	line.Send(map[string]any{"t": "vack", "n": 12})
	time.Sleep(2 * bridgeAckEvery)
	if n := len(f.seen()); n != bridgeUpInFlight+1 {
		t.Fatalf("%d POSTs out", n)
	}
	f.let <- struct{}{}
	waitFor(t, "the next POST", func() bool { return len(f.seen()) >= bridgeUpInFlight+2 })
	if next := f.seen()[bridgeUpInFlight+1]; next["v"] != float64(12) {
		t.Fatalf("the next POST is %v", next)
	}
}

// Through the relay the newest goes once a gap; on a direct link each goes as it comes.
func TestAcknowledgementsAreSpacedOnTheRelayOnly(t *testing.T) {
	for via, spaced := range map[string]bool{"": true, "turn:node-1": true, "192.168.1.20": false} {
		f, line := stuckLine(t, via)
		began := time.Now()
		line.Send(map[string]any{"t": "vack", "n": 1})
		line.Send(map[string]any{"t": "vack", "n": 2})
		line.Send(map[string]any{"t": "vack", "n": 3})
		waitFor(t, "the newest", func() bool {
			return slices.ContainsFunc(f.seen(), func(p map[string]any) bool { return p["v"] == float64(3) })
		})
		took := time.Since(began)
		waitFor(t, "every POST", func() bool { return spaced || len(f.seen()) == 3 }) // side by side, in any order
		if n := len(f.seen()); spaced && (n != 2 || took < bridgeAckEvery) || !spaced && n != 3 {
			t.Errorf("via %q: %d POSTs in %v", via, n, took)
		}
	}
}

// A view that decodes H.264 says so as it dials, so the machine sends no JPEG before the first key frame.
func TestAViewSaysItTakesH264AsItDials(t *testing.T) {
	for says, want := range map[[2]bool]string{
		{true, false}:  "/api/browser/a%20b/stream?w=1280&h=800&h264=1",
		{true, true}:   "/api/browser/a%20b/stream?w=1280&h=800&h264=1&preview=1",
		{false, true}:  "/api/browser/a%20b/stream?w=1280&h=800", // its first JPEG is the picture itself
		{false, false}: "/api/browser/a%20b/stream?w=1280&h=800",
	} {
		dialled := make(chan string, 1)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				dialled <- r.URL.Query().Get("path")
			}
			w.WriteHeader(404)
		}))
		c := api.NewConsole(nil)
		c.Enter(api.Scope{Base: srv.URL})
		line := (&Remote{API: c}).OpenCast("a b", CastHandlers{H264: says[0], Preview: says[1]})
		select {
		case got := <-dialled:
			if got != want {
				t.Errorf("H.264, no picture %v dials %q, want %q", says, got, want)
			}
		case <-time.After(5 * time.Second):
			t.Error("nothing was dialled")
		}
		line.Close()
		srv.Close()
	}
}

// A view says how large and how sharp it shows the picture in the address it dials: its first offer, which
// the machine then has before its first picture. It is asked off the caller's goroutine, which opens the
// line before it knows its size; one that says nothing dials as a view always did.
func TestAViewSaysItsSizeAsItDials(t *testing.T) {
	stream := "/api/browser/b/stream?w=1280&h=800"
	for name, tc := range map[string]struct {
		ask  CastAsk
		want string
	}{
		"a page on a 3x phone": {CastAsk{W: 368, H: 638, Scale: 3}, stream + "&vw=368&vh=638&vs=3"},
		"a half step":          {CastAsk{W: 368, H: 638, Scale: 2.5}, stream + "&vw=368&vh=638&vs=2.5"},
		"no scale to say":      {CastAsk{W: 1200, H: 700}, stream + "&vw=1200&vh=700"},
		"not sized in time":    {CastAsk{}, stream},
		"half a size":          {CastAsk{W: 368, Scale: 2}, stream},
	} {
		dialled := make(chan string, 1)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				dialled <- r.URL.Query().Get("path")
			}
			w.WriteHeader(404)
		}))
		c := api.NewConsole(nil)
		c.Enter(api.Scope{Base: srv.URL})
		asked := make(chan struct{})
		line := (&Remote{API: c}).OpenCast("b", CastHandlers{Ask: func(context.Context) CastAsk {
			<-asked // the view is sized after OpenCast is back
			return tc.ask
		}})
		select {
		case got := <-dialled:
			t.Errorf("%s: dialled %q before the view was asked", name, got)
		case <-time.After(30 * time.Millisecond):
		}
		close(asked)
		select {
		case got := <-dialled:
			if got != tc.want {
				t.Errorf("%s: dials %q, want %q", name, got, tc.want)
			}
		case <-time.After(5 * time.Second):
			t.Errorf("%s: nothing was dialled", name)
		}
		line.Close()
		srv.Close()
	}
}

// A line closed while its view was asked dials nothing.
func TestALineClosedBeforeItsViewAnswersDialsNothing(t *testing.T) {
	dialled := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dialled <- r.URL.String()
		w.WriteHeader(404)
	}))
	defer srv.Close()
	c := api.NewConsole(nil)
	c.Enter(api.Scope{Base: srv.URL})
	ended := make(chan struct{})
	line := (&Remote{API: c}).OpenCast("b", CastHandlers{Ask: func(ctx context.Context) CastAsk {
		<-ctx.Done() // the line's end is the wait's end
		close(ended)
		return CastAsk{W: 368, H: 638}
	}})
	line.Close()
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the view was asked on after the line closed")
	}
	select {
	case got := <-dialled:
		t.Errorf("a closed line dialled %q", got)
	case <-time.After(100 * time.Millisecond):
	}
}
