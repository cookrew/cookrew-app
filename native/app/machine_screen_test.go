package app

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
)

// The address is read here as shared/use-url.ts reads it (tests/use-url.test.ts): a rule in two languages.
func TestMachineScreenAddress(t *testing.T) {
	const id = "8ecc50fd-9068-8ef8-a3b8-a8c76fdea6f9"
	for address, want := range map[string]string{
		"screen://main?machine=" + id:                 id + " screen:main",
		"screen://2?machine=" + strings.ToUpper(id):   id + " screen:2",
		"window://Safari?id=41&machine=" + id:         id + " window:41",
		"screen://main":                               "",
		"window://Safari?id=41":                       "",
		"screen://main?machine=":                      "",
		"screen://main?machine=../x":                  "",
		"screen://main?roi=0,0,100,100&machine=" + id: "",
		"screen://0?machine=" + id:                    "",
		"window://Safari?machine=" + id:               "",
		"window://Safari?id=41&phone=1&machine=" + id: "",
		"adb://default?machine=" + id:                 "",
		"https://example.com/?machine=" + id:          "",
	} {
		machine, src, ok := machineScreenOf(address)
		got := ""
		if ok {
			got = machine + " " + src
		}
		if got != want {
			t.Errorf("%s: %q, want %q", address, got, want)
		}
	}
}

// pointAtMachine makes the first browser card of a store's canvas name another machine's screen.
func pointAtMachine(t *testing.T, s *Store, machine string) string {
	t.Helper()
	for i := range s.Workspace.Nodes {
		if n := &s.Workspace.Nodes[i]; n.Kind == "browser" && n.File == nil {
			n.URL, n.Tabs, n.ActiveTabID = "screen://main?machine="+strings.ToLower(machine), nil, ""
			return n.ID
		}
	}
	t.Skip("the fixture's canvas has no browser card")
	return ""
}

// A card of another machine's screen stands on its face on every way in: nothing is streamed
// for it here, and its one button is the way into that machine.
// See postmortem/2026-12-25-everything-to-another-computer-slow-after-opening-its-screen.md
func TestAMachineScreenCardIsAWayInOnEverySource(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		id := pointAtMachine(t, sw.s, "8ecc50fd-9068-8ef8-a3b8-a8c76fdea6f9")
		sw.s.openItem(id)
		sw.settle()
		keysOf(t, sw.tt, "Open its screen")
		if v := sw.s.cast; v != nil && v.line != nil {
			t.Fatal("a line was dialled for a card that streams nothing here")
		}
	})
}

// Handed over on a desk: the press goes into that machine, asks it for the screen the card names
// with the key held for it, and opens the card it answers with; out of the machine, the card is open
// again to hand back at.
func TestAMachineScreenHandedOverOpensInThatMachine(t *testing.T) {
	s, desk, view, wait, other := guestFlow(t, "K-other", nil)
	inner, _ := url.Parse(desk.srv.URL)
	// What the machine was asked: its handler's goroutine writes it, the test reads it.
	var mu sync.Mutex
	var asked []string
	askedNow := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
	far := ""
	for _, n := range s.Workspace.Nodes {
		if n.Kind == "browser" {
			far = n.ID // the machine's canvas is the fixture's too: the card it "makes" is one it has
		}
	}
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/use/sources/open" {
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			asked = append(asked, r.Header.Get("Authorization")+" "+string(body))
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"ok":true,"card":{"id":%q,"name":"Main display","url":"screen://main"}}`, far)
			return
		}
		httputil.NewSingleHostReverseProxy(inner).ServeHTTP(w, r)
	}))
	t.Cleanup(front.Close)
	desk.srv = front

	id := pointAtMachine(t, s, other.ID)
	s.openHandoff(handoff{CardID: id, CardName: "Linux desktop", Reason: "Sign in there", AgentName: "Agent"})
	if s.p6.guest == nil || s.p6.guest.id != other.ID {
		t.Fatal("not inside the machine the card names")
	}
	g := s.p6.guest
	if s.item != "" || g.backTo != id {
		t.Fatalf("the card %q is still open over the machine (back to %q)", s.item, g.backTo)
	}
	wait("its screen asked for and opened", func() bool { return len(askedNow()) > 0 && g.st != nil && g.st.item == far })
	var pick map[string]any
	first := askedNow()[0]
	auth, body, _ := strings.Cut(first, " {")
	if json.Unmarshal([]byte("{"+body), &pick) != nil || pick["source"] != "screen:main" || auth != "Bearer K-other" {
		t.Fatalf("asked %q", first)
	}
	view.Frame()
	if n := len(askedNow()); g.screenJump != "" || n != 1 {
		t.Fatalf("asked %d times, jump %q", n, g.screenJump)
	}
	// Out of the machine, the card is open again.
	s.leaveMachine()
	view.Frame()
	if s.item != id {
		t.Fatalf("out of the machine at %q, not at the card", s.item)
	}
}

// A screen that cannot be opened (asleep, locked, a grant) leaves the picker up, which says why.
func TestAMachineScreenThatWillNotOpenShowsThePicker(t *testing.T) {
	s, _, _, wait, other := guestFlow(t, "K-other", nil)
	id := pointAtMachine(t, s, other.ID)
	s.openItem(id)
	s.openMachineScreen(other.ID, "screen:main")
	g := s.p6.guest
	wait("the picker", func() bool { return g != nil && g.st != nil && g.st.use.picker != nil })
	if !g.st.use.picker.remoteDesktop {
		t.Fatal("not the remote desktop's picker")
	}
}
