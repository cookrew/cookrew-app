//go:build !js && !android && !ios

package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// farMachine stands for another machine of the account: its Note host (board), which takes a
// write from its own origin only (note-site/server.mjs), and the line to its loopback as
// loopback-forward.ts answers it: the page's request sent to its own 127.0.0.1:<port>.
type farMachine struct {
	port  int
	board *httptest.Server
	mu    sync.Mutex
	asked []int
}

func newFarMachine(t *testing.T, port int) *farMachine {
	t.Helper()
	own := fmt.Sprintf("http://127.0.0.1:%d", port)
	m := &farMachine{port: port}
	m.board = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" && origin != own {
			http.Error(w, "local board only", http.StatusForbidden)
			return
		}
		if r.Method == http.MethodPost {
			said, _ := io.ReadAll(r.Body)
			_, _ = fmt.Fprintf(w, `{"ok":true,"said":%q}`, said)
			return
		}
		_, _ = w.Write([]byte("the board of " + r.URL.Path))
	}))
	t.Cleanup(m.board.Close)
	return m
}

func (m *farMachine) Loopback(ctx context.Context, port int, req source.LoopRequest) (source.LoopAnswer, error) {
	m.mu.Lock()
	m.asked = append(m.asked, port)
	m.mu.Unlock()
	var body io.Reader
	if req.Body != "" {
		raw, _ := base64.StdEncoding.DecodeString(req.Body)
		body = strings.NewReader(string(raw))
	}
	ask, err := http.NewRequestWithContext(ctx, req.Method, m.board.URL+req.Path, body)
	if err != nil {
		return source.LoopAnswer{}, err
	}
	for _, h := range req.Headers {
		ask.Header.Add(h[0], h[1])
	}
	res, err := http.DefaultClient.Do(ask)
	if err != nil {
		return source.LoopAnswer{}, err
	}
	defer res.Body.Close()
	got, _ := io.ReadAll(res.Body)
	return source.LoopAnswer{Status: res.StatusCode, Headers: [][2]string{{"content-type", "text/plain"}}, Body: base64.StdEncoding.EncodeToString(got)}, nil
}

func (m *farMachine) ports() []int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]int(nil), m.asked...)
}

// Owner 12-25: another machine's coboard shows in this window as a page, the phone's way. A
// desktop's view, given the line to that machine, serves its loopback here: the page is read and
// written through it, only by the view that holds its key, and the card is told the machine's
// own address. Before the line is given, a loopback page is this machine's own.
func TestADesktopViewServesAnotherMachinesLoopbackOverItsLine(t *testing.T) {
	// The machine's port is taken on this desktop (its own Note host could hold the same one):
	// the page is served at another, and still writes as the machine's own origin.
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	port := taken.Addr().(*net.TCPAddr).Port
	far := newFarMachine(t, port)
	board := fmt.Sprintf("http://127.0.0.1:%d/d/studio", port)

	var pages macPages
	if pages.reached() {
		t.Fatal("a view with no line to another machine serves its loopback")
	}
	if got := pages.remote(board); got != board {
		t.Fatalf("an address of this machine was renamed: %s", got)
	}
	pages.reach(nil)
	if pages.reached() {
		t.Fatal("no line counts as one")
	}
	pages.reach(far)
	var key source.CardCookie
	at, err := pages.local(board, func(_ string, c source.CardCookie) error { key = c; return nil })
	if err != nil {
		t.Fatal(err)
	}
	defer pages.stop()
	if at == board || !strings.HasPrefix(at, "http://127.0.0.1:") || !strings.HasSuffix(at, "/d/studio") {
		t.Fatalf("the page is loaded at %s", at)
	}
	if key.Name != loopCookie || key.Value == "" || !key.HTTPOnly || key.Domain != "127.0.0.1" {
		t.Fatalf("the view's key: %+v", key)
	}
	if got := pages.remote(at); got != board {
		t.Fatalf("the card is told %s, want the machine's own %s", got, board)
	}
	here := strings.TrimSuffix(at, "/d/studio")
	do := func(method, url, body string, withKey bool) (int, string) {
		req, _ := http.NewRequest(method, url, strings.NewReader(body))
		if withKey {
			req.AddCookie(&http.Cookie{Name: key.Name, Value: key.Value})
		}
		if method == http.MethodPost {
			// As the page sends it from where it was loaded: this desktop's port.
			req.Header.Set("Origin", here)
			req.Header.Set("Referer", at)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		got, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(got)
	}
	if code, _ := do("GET", at, "", false); code != http.StatusForbidden {
		t.Fatalf("another process of this desktop read the board: %d", code)
	}
	if code, body := do("GET", at, "", true); code != 200 || body != "the board of /d/studio" {
		t.Fatalf("the page: %d %q", code, body)
	}
	// A command typed into the board: the machine hears its own origin, and takes it.
	if code, body := do("POST", here+"/api/d/studio/op", `{"input":"L1","value":"You: accept"}`, true); code != 200 || !strings.Contains(body, `"ok":true`) || !strings.Contains(body, "You: accept") {
		t.Fatalf("a command typed into the board was not taken: %d %s", code, body)
	}
	for _, asked := range far.ports() {
		if asked != port {
			t.Fatalf("the machine was asked for its port %d, want %d", asked, port)
		}
	}
	if len(far.ports()) != 2 {
		t.Fatalf("the machine was asked %d times, want the page and the command", len(far.ports()))
	}
	// A page that is not a forwardable loopback page is never served this way.
	for _, url := range []string{"http://127.0.0.1:80/d/x", "https://127.0.0.1:44247/d/x"} {
		if _, err := pages.local(url, func(string, source.CardCookie) error { return nil }); err == nil {
			t.Errorf("%s was served from the machine", url)
		}
	}
	if got, err := pages.local("https://cookrew.dev/app/note", func(string, source.CardCookie) error { return nil }); err != nil || got != "https://cookrew.dev/app/note" {
		t.Fatalf("a page of the internet: %s %v", got, err)
	}
	pages.stop()
	if res, err := http.Get(at); err == nil {
		res.Body.Close()
		if res.StatusCode == 200 {
			t.Fatal("still serving after the view went")
		}
	}
}

// The request the machine hears names its own origin only where the page's did this desktop's.
func TestALoopbackRequestNamesTheMachinesOwnOrigin(t *testing.T) {
	req := source.LoopRequest{Headers: [][2]string{
		{"Origin", "http://127.0.0.1:5001"}, {"Referer", "http://127.0.0.1:5001/d/x?y=1"},
		{"X-Else", "http://127.0.0.1:5001"}, {"Accept", "*/*"},
	}}
	got := asMacOrigin(req, 5001, 44247)
	want := [][2]string{{"Origin", "http://127.0.0.1:44247"}, {"Referer", "http://127.0.0.1:44247/d/x?y=1"}, {"X-Else", "http://127.0.0.1:5001"}, {"Accept", "*/*"}}
	for i := range want {
		if got.Headers[i] != want[i] {
			t.Fatalf("header %d: %v, want %v", i, got.Headers[i], want[i])
		}
	}
	// Another site's origin, or a port that only begins the same, is left as the page said it.
	other := asMacOrigin(source.LoopRequest{Headers: [][2]string{{"Origin", "http://127.0.0.1:50010"}, {"Referer", "https://evil.example/"}}}, 5001, 44247)
	if other.Headers[0][1] != "http://127.0.0.1:50010" || other.Headers[1][1] != "https://evil.example/" {
		t.Fatalf("an origin that is not the page's was renamed: %v", other.Headers)
	}
	same := asMacOrigin(source.LoopRequest{Headers: [][2]string{{"Origin", "http://127.0.0.1:44247"}}}, 44247, 44247)
	if same.Headers[0][1] != "http://127.0.0.1:44247" {
		t.Fatalf("the machine's own port: %v", same.Headers)
	}
}

// reachHost makes views that can serve another machine's loopback (macReacher), as MyGo's do.
type reachHost struct {
	*fakeHost
	mu    sync.Mutex
	views []*reachView
}

type reachView struct {
	*fakeView
	mu  sync.Mutex
	mac source.MacLoopback
}

func (v *reachView) ReachMac(mac source.MacLoopback) { v.mu.Lock(); v.mac = mac; v.mu.Unlock() }
func (v *reachView) line() source.MacLoopback        { v.mu.Lock(); defer v.mu.Unlock(); return v.mac }

func (h *reachHost) NewView(card string) (nativeView, error) {
	inner, err := h.fakeHost.NewView(card)
	if err != nil {
		return nil, err
	}
	v := &reachView{fakeView: inner.(*fakeView)}
	h.mu.Lock()
	h.views = append(h.views, v)
	h.mu.Unlock()
	return v, nil
}

// lineChrome is a card's cookie link that also reaches its machine's loopback (source.Remote).
type lineChrome struct {
	chrome
	*farMachine
}

// A page of another machine entered in the window is given the line to it before it loads; a
// card of this desktop's own never is, whatever its cookie link can reach: its loopback pages
// are this machine's, loaded as they are.
func TestOnlyAnotherMachinesPageIsGivenALineOnADesktop(t *testing.T) {
	q := uiQueue{ch: make(chan func(), 64)}
	host := &reachHost{fakeHost: &fakeHost{name: "desk", q: q}}
	set := newNativeSet(t.Context(), func() nativeHost { return host })
	far := newFarMachine(t, 44247)
	const board = "http://127.0.0.1:44247/d/studio"
	show := func(card app.NativeCard) {
		ui.Render(func(c *ui.Context) { set.Show(c, card, 600, 400, 0, false, func() {}) }, 600, 400, 1)
	}
	show(app.NativeCard{ID: "studio/c1", URL: board, Away: true, Reach: far})
	q.drainUntil(t, "the far board's view made", func() bool { p := set.pages["studio/c1"]; return p != nil && p.view != nil })
	show(app.NativeCard{ID: "c1", URL: "http://127.0.0.1:5410/d/mine", Cookies: &lineChrome{farMachine: far}})
	q.drainUntil(t, "this machine's own board's view made", func() bool { p := set.pages["c1"]; return p != nil && p.view != nil })
	host.mu.Lock()
	views := append([]*reachView(nil), host.views...)
	host.mu.Unlock()
	if len(views) != 2 {
		t.Fatalf("%d views made", len(views))
	}
	for _, v := range views {
		switch v.card {
		case "studio/c1":
			if v.line() != source.MacLoopback(far) {
				t.Fatalf("another machine's page was not given the line to it: %v", v.line())
			}
		case "c1":
			if v.line() != nil {
				t.Fatal("this desktop's own card was sent to another machine for its own loopback")
			}
		}
	}
	if cardFar {
		t.Fatal("a desktop's own cards are on this machine") // this file runs on a desktop
	}
	// It is no card of this machine's: never held for an agent's step.
	if held := set.Held(); len(held) != 0 && held[0].Card == "studio/c1" {
		t.Fatalf("another machine's board is held for this machine's agents: %+v", held)
	}
}
