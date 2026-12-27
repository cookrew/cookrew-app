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

// patchMac is a machine that tells changes: its document is read once, and its stream carries the frames
// the test hands it. A dial that says another document than the machine's is sent the whole one.
type patchMac struct {
	mu     sync.Mutex
	doc    string
	tag    string
	dials  []string // each dial's query
	frames chan string
	cut    chan struct{}
}

func (m *patchMac) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	doc, tag, cut := m.doc, m.tag, m.cut
	if r.URL.Path == "/api/events" {
		m.dials = append(m.dials, r.URL.RawQuery)
	}
	m.mu.Unlock()
	if r.URL.Path == "/api/workspace" {
		fmt.Fprint(w, doc)
		return
	}
	if r.URL.Path != "/api/events" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	if have := r.URL.Query().Get("have"); have != "" && have != tag {
		fmt.Fprintf(w, "event: workspace\ndata: %s\n\n", doc)
	}
	fmt.Fprint(w, "event: hb\ndata: 1\n\n")
	w.(http.Flusher).Flush()
	for {
		select {
		case frame := <-m.frames:
			fmt.Fprintf(w, "event: workspace-patch\ndata: %s\n\n", frame)
			w.(http.Flusher).Flush()
		case <-cut:
			return
		case <-r.Context().Done():
			return
		}
	}
}

func (m *patchMac) dialled() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.dials)
}

type heardCanvas struct {
	Tag   string
	Nodes []struct {
		ID           string `json:"id"`
		Content      string
		ContentBytes int
		ContentTag   string
		X            int
	}
}

// A change comes as what changed and the app is told the whole document, as ever; a note that is cut
// comes cut in the change, with its size and its tag; and a change that starts from a document this
// device does not hold dials the stream again, saying the one it does.
func TestAChangeIsLaidAndTheAppIsToldTheWholeDocument(t *testing.T) {
	const note = `{"id":"n1","type":"note","content":"a head","contentBytes":9000,"contentTag":"tag-one"}`
	mac := &patchMac{
		tag:    "t1",
		doc:    `{"tag":"t1","seq":"run.1","name":"desk","nodes":[` + note + `,{"id":"c1","type":"terminal","x":1}]}`,
		frames: make(chan string),
		cut:    make(chan struct{}),
	}
	server := httptest.NewServer(mac)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); server.CloseClientConnections(); server.Close() })
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	r := &Remote{API: client}
	var mu sync.Mutex
	var heard []heardCanvas
	go r.Follow(ctx, func(c Change) {
		if c.Kind != WorkspaceChanged {
			return
		}
		var doc heardCanvas
		if err := json.Unmarshal(c.Payload, &doc); err != nil {
			t.Errorf("the app was told no document: %v", err)
		}
		mu.Lock()
		heard = append(heard, doc)
		mu.Unlock()
	})
	last := func() heardCanvas {
		mu.Lock()
		defer mu.Unlock()
		if len(heard) == 0 {
			return heardCanvas{}
		}
		return heard[len(heard)-1]
	}
	wait := func(what string, ok func() bool) {
		t.Helper()
		for i := 0; i < 1000 && !ok(); i++ {
			time.Sleep(5 * time.Millisecond)
		}
		if !ok() {
			t.Fatalf("%s: last heard %+v, dials %q", what, last(), mac.dialled())
		}
	}
	send := func(frame string) {
		t.Helper()
		select {
		case mac.frames <- frame:
		case <-time.After(5 * time.Second):
			t.Fatalf("no stream took the frame; dials %q", mac.dialled())
		}
	}

	wait("the first dial", func() bool { return len(mac.dialled()) == 1 })
	if q := mac.dialled()[0]; !containsAll(q, "canvas=1", "notes=later", "changes=1") {
		t.Fatalf("the dial asks %q", q)
	}
	if _, err := r.Workspace(context.Background()); err != nil {
		t.Fatal(err)
	}

	// The note written on another device, and the card moved: 2 nodes, not the document.
	send(`{"from":"t1","to":"t2","seq":"run.2","nodes":[` +
		`{"id":"n1","type":"note","content":"another head","contentBytes":9100,"contentTag":"tag-two"},` +
		`{"id":"c1","type":"terminal","x":7}]}`)
	wait("the change laid", func() bool { return last().Tag == "t2" })
	got := last()
	if len(got.Nodes) != 2 || got.Nodes[0].ID != "n1" || got.Nodes[1].X != 7 {
		t.Fatalf("the document told: %+v", got)
	}
	if n := got.Nodes[0]; n.Content != "another head" || n.ContentBytes != 9100 || n.ContentTag != "tag-two" {
		t.Fatalf("a cut note came out of a change otherwise than cut: %+v", n)
	}

	// A change from a document this device never held: nothing is told, and the stream is dialled again
	// saying the one it holds. The machine cannot say what changed since, and sends its document.
	mac.mu.Lock()
	mac.tag = "t9"
	mac.doc = `{"tag":"t9","seq":"run.9","name":"desk","nodes":[` + note + `]}`
	mac.mu.Unlock()
	send(`{"from":"t7","to":"t8","seq":"run.8","gone":["c1"]}`)
	wait("the whole document after a change that did not fit", func() bool { return last().Tag == "t9" })
	dials := mac.dialled()
	if len(dials) != 2 || !containsAll(dials[1], "changes=1", "have=t2") {
		t.Fatalf("the dials: %q", dials)
	}
	mu.Lock()
	defer mu.Unlock()
	for _, doc := range heard {
		if doc.Tag == "t8" || len(doc.Nodes) == 0 {
			t.Fatalf("a change that did not fit was laid: %+v", doc)
		}
	}
}

func containsAll(s string, words ...string) bool {
	parts := strings.Split(s, "&")
	return !slices.ContainsFunc(words, func(word string) bool { return !slices.Contains(parts, word) })
}
