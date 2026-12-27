package source

import (
	"bytes"
	"encoding/base64"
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

// fakeBridge is main/socket-bridge.ts's v2 session as far as the line sees it.
type fakeBridge struct {
	t       *testing.T
	mu      sync.Mutex
	dials   []string
	posts   []map[string]any
	gone    bool
	streams chan chan string // each stream's events, written by the test
}

func (f *fakeBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/socket-bridge":
		f.mu.Lock()
		f.dials = append(f.dials, r.URL.RawQuery)
		f.mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		events := make(chan string, 16)
		f.streams <- events
		for {
			select {
			case <-r.Context().Done():
				return
			case ev, ok := <-events:
				if !ok {
					return // the stream drops, as a phone's network does
				}
				fmt.Fprint(w, ev)
				w.(http.Flusher).Flush()
			}
		}
	case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/socket-bridge/"):
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		gone := f.gone
		if !gone {
			body["id"] = strings.TrimPrefix(r.URL.Path, "/api/socket-bridge/")
			f.posts = append(f.posts, body)
		}
		f.mu.Unlock()
		if gone {
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(204)
	default:
		w.WriteHeader(404)
	}
}

func sse(name string, data any) string {
	b, _ := json.Marshal(data)
	return "event: " + name + "\ndata: " + string(b) + "\n\n"
}

func (f *fakeBridge) postsWith(key string) []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []map[string]any
	for _, p := range f.posts {
		if _, ok := p[key]; ok {
			out = append(out, p)
		}
	}
	return out
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestBridgeLineCarriesTheCast(t *testing.T) {
	f := &fakeBridge{t: t, streams: make(chan chan string, 4)}
	srv := httptest.NewServer(f)
	defer srv.Close()
	c := api.NewConsole(func() string { return "session" })
	c.Enter(api.Scope{Base: srv.URL})
	r := &Remote{API: c}

	var mu sync.Mutex
	var opened, closed int
	var got []map[string]any
	beats, resuming := 0, []bool{}
	line := r.OpenCast("rr browser", CastHandlers{
		OnBeat:     func() { mu.Lock(); beats++; mu.Unlock() },
		OnResuming: func(on bool) { mu.Lock(); resuming = append(resuming, on); mu.Unlock() },
		OnOpen:     func() { mu.Lock(); opened++; mu.Unlock() },
		OnClose:    func() { mu.Lock(); closed++; mu.Unlock() },
		OnMessage: func(m map[string]any) {
			mu.Lock()
			got = append(got, m)
			mu.Unlock()
		},
	})
	defer line.Close()
	first := <-f.streams
	if q := f.dials[0]; q != "path=%2Fapi%2Fbrowser%2Frr%2520browser%2Fstream%3Fw%3D1280%26h%3D800&v=2" {
		t.Fatalf("dial query %q", q)
	}
	jpeg := []byte{0xff, 0xd8, 0xff, 1, 2, 3}
	first <- sse("id", map[string]any{"id": "sess-1", "v": 2, "acks": true})
	first <- sse("c", []any{1, `{"t":"ready","w":800,"h":600,"revision":3}`})
	first <- sse("f", `{"t":"frame","seq":7,"data":"`+base64.StdEncoding.EncodeToString(jpeg)+`","meta":{"revision":3}}`)
	first <- sse("b", map[string]any{"t": "same", "seq": 8})
	first <- sse("c", []any{1, `{"t":"ready","w":1,"h":1}`}) // a replay already seen
	first <- sse("hb", map[string]any{})
	// An H.264 chunk comes as its own event (socket-bridge-session.ts · videoChunk), its base64 as bytes.
	first <- sse("v", `{"t":"vframe","seq":9,"n":1,"key":true,"codec":"avc1.4d0033","w":800,"h":600,"data":"AAAAAWc=","meta":{"revision":3}}`)
	waitFor(t, "four messages", func() bool { mu.Lock(); defer mu.Unlock(); return opened == 1 && len(got) == 4 })
	mu.Lock()
	if b, _ := got[3]["h264"].([]byte); got[3]["t"] != "vframe" || !bytes.Equal(b, []byte{0, 0, 0, 1, 0x67}) || got[3]["data"] != nil {
		t.Fatalf("vframe: %v", got[3])
	}
	mu.Unlock()
	if remote, ok := line.(CastRemote); !ok || !remote.Remote() {
		t.Fatal("a line through the relay does not say it is remote (its view would never ask for H.264)")
	}
	mu.Lock()
	if got[0]["t"] != "ready" || got[0]["w"] != float64(800) {
		t.Fatalf("ready: %v", got[0])
	}
	if b, _ := got[1]["jpeg"].([]byte); !bytes.Equal(b, jpeg) || got[1]["data"] != nil || got[1]["seq"] != float64(7) {
		t.Fatalf("frame: %v", got[1])
	}
	if got[2]["t"] != "same" {
		t.Fatalf("same: %v", got[2])
	}
	mu.Unlock()

	// Input goes numbered; a paint receipt rides as `a`; two moves fold into one.
	line.Send(map[string]any{"t": "painted", "seq": 7})
	waitFor(t, "the receipt", func() bool { return len(f.postsWith("a")) > 0 })
	line.Send(map[string]any{"t": "down", "x": 10.5, "y": 20, "revision": 3, "frameSeq": 7})
	waitFor(t, "the press", func() bool { return len(f.postsWith("m")) > 0 })
	p := f.postsWith("m")[0]
	if p["id"] != "sess-1" || p["s"] != float64(1) {
		t.Fatalf("post %v", p)
	}
	if m := p["m"].([]any); len(m) != 1 || m[0] != `{"t":"down","frameSeq":7,"revision":3,"x":10.5,"y":20}` {
		t.Fatalf("texts %v", p["m"])
	}

	// The stream drops: the same session is dialled from the last numbered message.
	close(first)
	second := <-f.streams
	f.mu.Lock()
	resume := f.dials[1]
	f.mu.Unlock()
	if resume != "resume=sess-1&after=1" {
		t.Fatalf("resume query %q", resume)
	}
	second <- sse("id", map[string]any{"id": "sess-1", "v": 2, "acks": true})
	second <- sse("c", []any{2, `{"t":"viewport-state","revision":4,"width":900,"height":700}`})
	waitFor(t, "the message after the resume", func() bool { mu.Lock(); defer mu.Unlock(); return len(got) == 4 })
	line.Send(map[string]any{"t": "key", "key": "Enter", "code": "Enter", "revision": 4})
	waitFor(t, "the key", func() bool {
		for _, p := range f.postsWith("m") {
			if p["s"] == float64(2) {
				return true
			}
		}
		return false
	})
	mu.Lock()
	if opened != 1 || closed != 0 {
		t.Fatalf("opened %d closed %d across a resume", opened, closed)
	}
	if beats != 1 || !slices.Equal(resuming, []bool{true, false}) {
		t.Errorf("%d beats heard, resuming told %v", beats, resuming)
	}
	mu.Unlock()

	// The Mac forgot the session: the line ends, and the view is told once.
	f.mu.Lock()
	f.gone = true
	f.mu.Unlock()
	line.Send(map[string]any{"t": "text", "text": "hi", "revision": 4})
	waitFor(t, "the close", func() bool { mu.Lock(); defer mu.Unlock(); return closed == 1 })
	line.Close()
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if closed != 1 {
		t.Fatalf("closed %d times", closed)
	}
}

func TestBridgeLineSaysGoodbye(t *testing.T) {
	f := &fakeBridge{t: t, streams: make(chan chan string, 4)}
	srv := httptest.NewServer(f)
	defer srv.Close()
	c := api.NewConsole(nil)
	c.Enter(api.Scope{Base: srv.URL})
	opened := make(chan struct{})
	line := (&Remote{API: c}).OpenCast("b", CastHandlers{OnOpen: func() { close(opened) }})
	s := <-f.streams
	s <- sse("id", map[string]any{"id": "s2", "v": 2})
	<-opened
	line.Close()
	waitFor(t, "the goodbye", func() bool { return len(f.postsWith("end")) == 1 })
}

func TestCastMessage(t *testing.T) {
	if m := castMessage(`{"t":"frame","seq":1,"data":"data:image/jpeg;base64,AQID"}`); !bytes.Equal(m["jpeg"].([]byte), []byte{1, 2, 3}) {
		t.Fatalf("data url frame: %v", m)
	}
	if castMessage("not json") != nil || castMessage(`[1]`) != nil {
		t.Fatal("garbage read as a message")
	}
}
