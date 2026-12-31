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
// the test hands it. A dial that comes back saying another document than the machine's, or none, is
// sent the whole one.
//
// Each dial has frames of its own, and the test hands them to the newest dial: the stream the client holds.
// A dial the client left stands until the machine hears of the close. With one channel for all of them it
// stood first in line, and where it heard late it took the next frame and wrote it to nobody: on a rig made
// to hear 8 ms late the second test was red 20 runs of 20, in the words a race night had (12-31).
type patchMac struct {
	mu     sync.Mutex
	doc    string
	tag    string
	dials  []string       // each dial's query
	frames chan [2]string // the newest dial's
	cut    chan struct{}
}

func (m *patchMac) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	doc, tag, cut := m.doc, m.tag, m.cut
	var frames chan [2]string
	if r.URL.Path == "/api/events" {
		m.dials = append(m.dials, r.URL.RawQuery)
		frames = make(chan [2]string)
		m.frames = frames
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
	if q := r.URL.Query(); q.Get("boot") == "" && q.Get("have") != tag {
		fmt.Fprintf(w, "event: workspace\ndata: %s\n\n", doc)
	}
	fmt.Fprint(w, "event: hb\ndata: 1\n\n")
	w.(http.Flusher).Flush()
	for {
		select {
		case frame := <-frames:
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", frame[0], frame[1])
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

// becomes is the machine's document from now on.
func (m *patchMac) becomes(tag, doc string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tag, m.doc = tag, doc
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

// patchWorld is a Remote that follows a patchMac, and what the app was told of its document.
type patchWorld struct {
	t     *testing.T
	mac   *patchMac
	r     *Remote
	mu    sync.Mutex
	heard []heardCanvas
}

func followPatches(t *testing.T, tag, doc string) *patchWorld {
	w := &patchWorld{t: t, mac: &patchMac{tag: tag, doc: doc, cut: make(chan struct{})}}
	server := httptest.NewServer(w.mac)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() { cancel(); server.CloseClientConnections(); server.Close() })
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	w.r = &Remote{API: client}
	go w.r.Follow(ctx, func(c Change) {
		if c.Kind != WorkspaceChanged {
			return
		}
		var doc heardCanvas
		if err := json.Unmarshal(c.Payload, &doc); err != nil {
			t.Errorf("the app was told no document: %v", err)
		}
		w.mu.Lock()
		w.heard = append(w.heard, doc)
		w.mu.Unlock()
	})
	w.wait("the first dial", func() bool { return len(w.mac.dialled()) == 1 })
	if q := w.mac.dialled()[0]; !asks(q, "canvas=1", "notes=later", "changes=1") {
		t.Fatalf("the dial asks %q", q)
	}
	if _, err := w.r.Workspace(context.Background()); err != nil {
		t.Fatal(err)
	}
	return w
}

func (w *patchWorld) last() heardCanvas {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.heard) == 0 {
		return heardCanvas{}
	}
	return w.heard[len(w.heard)-1]
}

func (w *patchWorld) wait(what string, ok func() bool) {
	w.t.Helper()
	for i := 0; i < 1000 && !ok(); i++ {
		time.Sleep(5 * time.Millisecond)
	}
	if !ok() {
		w.t.Fatalf("%s: last heard %+v, dials %q", what, w.last(), w.mac.dialled())
	}
}

// send hands the stream that is open a frame: a change, or a whole document.
func (w *patchWorld) send(event, data string) {
	w.t.Helper()
	w.mac.mu.Lock()
	open := w.mac.frames
	w.mac.mu.Unlock()
	select {
	case open <- [2]string{event, data}:
	case <-time.After(5 * time.Second):
		w.t.Fatalf("no stream took the frame; dials %q", w.mac.dialled())
	}
}

// asks is whether a dial's query says each of these words.
func asks(query string, words ...string) bool {
	parts := strings.Split(query, "&")
	return !slices.ContainsFunc(words, func(word string) bool { return !slices.Contains(parts, word) })
}

// A change comes as what changed and the app is told the whole document, as ever; a note that is cut
// comes cut in the change, with its size and its tag; and a change that starts from a document this
// device does not hold dials the stream again, saying the one it does.
func TestAChangeIsLaidAndTheAppIsToldTheWholeDocument(t *testing.T) {
	const note = `{"id":"n1","type":"note","content":"a head","contentBytes":9000,"contentTag":"tag-one"}`
	w := followPatches(t, "t1", `{"tag":"t1","seq":"run.1","name":"desk","nodes":[`+note+`,{"id":"c1","type":"terminal","x":1}]}`)

	// The note written on another device, and the card moved: 2 nodes, not the document.
	w.send("workspace-patch", `{"from":"t1","to":"t2","seq":"run.2","nodes":[`+
		`{"id":"n1","type":"note","content":"another head","contentBytes":9100,"contentTag":"tag-two"},`+
		`{"id":"c1","type":"terminal","x":7}]}`)
	w.wait("the change laid", func() bool { return w.last().Tag == "t2" })
	got := w.last()
	if len(got.Nodes) != 2 || got.Nodes[0].ID != "n1" || got.Nodes[1].X != 7 {
		t.Fatalf("the document told: %+v", got)
	}
	if n := got.Nodes[0]; n.Content != "another head" || n.ContentBytes != 9100 || n.ContentTag != "tag-two" {
		t.Fatalf("a cut note came out of a change otherwise than cut: %+v", n)
	}

	// A change from a document this device never held: nothing is told, and the stream is dialled again
	// saying the one it holds. The machine cannot say what changed since, and sends its document.
	w.mac.becomes("t9", `{"tag":"t9","seq":"run.9","name":"desk","nodes":[`+note+`]}`)
	w.send("workspace-patch", `{"from":"t7","to":"t8","seq":"run.8","gone":["c1"]}`)
	w.wait("the whole document after a change that did not fit", func() bool { return w.last().Tag == "t9" })
	dials := w.mac.dialled()
	if len(dials) != 2 || !asks(dials[1], "changes=1", "have=t2") {
		t.Fatalf("the dials: %q", dials)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, doc := range w.heard {
		if doc.Tag == "t8" || len(doc.Nodes) == 0 {
			t.Fatalf("a change that did not fit was laid: %+v", doc)
		}
	}
}

// A document that cannot be taken apart (here two nodes of one id) takes no change, at this dial or the
// next: one dial again, which asks for no changes and says no document, and from then on every change
// comes whole, as before there were changes. It was a dial for every dial the machine answered.
func TestADocumentThatTakesNoChangeComesWholeFromThenOn(t *testing.T) {
	twice := func(tag string, x int) string {
		return fmt.Sprintf(`{"tag":%q,"seq":"run.1","name":"desk","nodes":[{"id":"c1","x":%d},{"id":"c1","x":2}]}`, tag, x)
	}
	w := followPatches(t, "t1", twice("t1", 1))
	w.mac.becomes("t2", twice("t2", 5))
	w.send("workspace-patch", `{"from":"t1","to":"t2","seq":"run.2","nodes":[{"id":"c1","x":5}]}`)
	w.wait("the whole document at the dial again", func() bool { return w.last().Tag == "t2" })
	dials := w.mac.dialled()
	if len(dials) != 2 || asks(dials[1], "changes=1") || strings.Contains(dials[1], "have=") || !asks(dials[1], "canvas=1", "notes=later") {
		t.Fatalf("the dials: %q", dials)
	}
	// A machine that was not asked for changes sends documents; one more of them is told, and nothing dials.
	w.mac.becomes("t3", twice("t3", 9))
	w.send("workspace", twice("t3", 9))
	w.wait("the next change, whole", func() bool { return w.last().Tag == "t3" })
	time.Sleep(150 * time.Millisecond)
	if dials := w.mac.dialled(); len(dials) != 2 {
		t.Fatalf("it dialled on: %q", dials)
	}
}
