package app

import (
	"context"
	"maps"
	"slices"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// farApp is a port of the machine an agent runs on; farDocs is a page of the web.
const (
	farApp  = "http://localhost:3000/app"
	farDocs = "https://example.com/docs"
)

// saidLinks is a machine whose agent said words with both links, read from elsewhere.
type saidLinks struct{ *stepsSource }

// saidLinksHere is that machine at its own window: launch settings without being a machine
// read from elsewhere are the sign (owners_rows_test.go).
type saidLinksHere struct{ *stepsSource }

func (saidLinksHere) LaunchStatus(context.Context) (*source.LaunchStatus, error) { return nil, nil }
func (saidLinksHere) SaveLaunch(context.Context, source.LaunchChoices) (*source.LaunchStatus, error) {
	return nil, nil
}

// saidLinksByName is that machine on a line that mints names for its ports.
type saidLinksByName struct {
	*stepsSource
	mac *fakeForward
}

func (m saidLinksByName) ForwardClaim(ctx context.Context, port int, path string) (source.ForwardClaim, error) {
	return m.mac.ForwardClaim(ctx, port, path)
}

// saidLinksWorld opens the conversation of an agent that said both links, on a machine as wrap makes it.
func saidLinksWorld(t *testing.T, sw *sourceWorld, wrap func(*stepsSource) source.Source) {
	t.Helper()
	whole, _ := lightTurn(t)
	whole = maps.Clone(whole)
	whole["reply"] = "It runs: [the app](" + farApp + "). Read [the docs](" + farDocs + ")."
	whole["activity"], whole["thoughts"] = []any{}, []any{} // one answer: steps would part the words at their places
	gate := make(chan struct{})
	close(gate)
	d := &stepsSource{Source: sw.s.src, whole: whole, light: whole, old: true, gate: gate, tails: make(chan map[string]any)}
	sw.s.src = wrap(d)
	sw.s.openFull("rr-reviewer")
	sw.until(t, "the agent's words", func() bool { return sw.tt.HasText("the docs") && sw.tt.HasText("the app") })
}

// handedLinks hears what is handed to this device's browser, by a link itself and by the plan.
type handedLinks struct {
	mu   sync.Mutex
	plan []string
}

func hearHanded(t *testing.T) *handedLinks {
	t.Helper()
	h := &handedLinks{}
	was := externalOpener
	externalOpener = func(href string) {
		h.mu.Lock()
		h.plan = append(h.plan, href)
		h.mu.Unlock()
	}
	t.Cleanup(func() { externalOpener = was })
	return h
}

func (h *handedLinks) all(sw *sourceWorld) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append(slices.Clone(sw.tt.OpenedURLs()), h.plan...)
}

// An agent's words may link to a port of its own machine. At that machine's window the link
// opens as written. From anywhere else the address as written is this device's port, and is
// never handed to its browser. A page of the web opens as written from everywhere.
func TestALinkToTheMachinesOwnPortIsNotOpenedAsWrittenFromElsewhere(t *testing.T) {
	onEverySource(t, 1280, func(t *testing.T, sw *sourceWorld) {
		handed := hearHanded(t)
		// The fixture's source is no machine's own (it has no launch settings), so which side of the
		// rule a way in stands on is said here, as the app's sources say it.
		elsewhere := sw.kind != sourceOwn
		saidLinksWorld(t, sw, func(d *stepsSource) source.Source {
			if elsewhere {
				return saidLinks{d}
			}
			return saidLinksHere{d}
		})
		if sw.s.isRemote() != elsewhere {
			t.Fatalf("the machine that said the links is read from elsewhere: %v", !elsewhere)
		}
		sw.press(t, "the docs")
		if got := handed.all(sw); !slices.Contains(got, farDocs) {
			t.Fatalf("a page of the web was not opened as written: %q", got)
		}
		if !elsewhere {
			sw.press(t, "the app")
			if got := handed.all(sw); !slices.Contains(got, farApp) {
				t.Fatalf("at the machine's own window its port was not opened as written: %q", got)
			}
			return
		}
		// This line mints no names: there is no way to that port from here, so the words stand
		// and there is nothing to press.
		for _, n := range sw.tt.AccessAll() {
			if n.Name == "the app" {
				t.Fatalf("a link to press where there is no way to the port: %+v", n)
			}
		}
		if got := handed.all(sw); !sw.tt.HasText("the app") || slices.Contains(got, farApp) {
			t.Fatalf("the words stand: %v; handed to this device's browser: %q", sw.tt.HasText("the app"), got)
		}
	})
}

// Where the line to the machine mints names for its ports, the link is the way to that port: a
// press asks the machine for a claim and opens it on the first name this device reaches.
func TestALinkToTheMachinesOwnPortOpensByNameFromElsewhere(t *testing.T) {
	wasProbe := forwardProbe
	forwardProbe = func(context.Context, string) bool { return true }
	t.Cleanup(func() { forwardProbe = wasProbe })
	const name = "p3000--10-0-0-7.abcd1234-aaaa.d.cookrew.dev"
	onEverySource(t, 1280, func(t *testing.T, sw *sourceWorld) {
		if sw.kind == sourceOwn {
			return // its own port is its own to open as written
		}
		handed := hearHanded(t)
		mac := &fakeForward{claim: source.ForwardClaim{Names: []string{name}, Port: 8643, Claim: "/__cookrew/claim?t=abc.def"}}
		saidLinksWorld(t, sw, func(d *stepsSource) source.Source { return saidLinksByName{d, mac} })
		sw.press(t, "the app")
		sw.until(t, "the claim's page", func() bool { return len(handed.all(sw)) > 0 })
		if got, want := handed.all(sw), []string{"https://" + name + ":8643/__cookrew/claim?t=abc.def"}; !slices.Equal(got, want) {
			t.Fatalf("handed to the browser %q, want %q", got, want)
		}
		if len(mac.asked) != 1 || mac.asked[0] != "/app" {
			t.Fatalf("the claim is for the path the link names: %q", mac.asked)
		}
	})
}
