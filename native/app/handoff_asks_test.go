package app

import (
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// handoffShot keeps the frame as a picture when CHAT_SHOT names a folder, as the chat page's tests do.
func handoffShot(t *testing.T, tt interface{ Image() *image.RGBA }, name string) {
	dir := os.Getenv("CHAT_SHOT")
	if dir == "" {
		return
	}
	f, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, tt.Image()); err != nil {
		t.Fatal(err)
	}
}

// handoffSource is the fixture's machine with handoffs: what was handed back, as asked.
type handoffSource struct {
	source.Source
	back chan [2]string
}

func (h *handoffSource) Handoffs(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`[]`), nil
}

func (h *handoffSource) HandBack(_ context.Context, cardID, outcome string) error {
	h.back <- [2]string{cardID, outcome}
	return nil
}

// refusedHandBacks is a machine, or a room's door, that takes no hand-back, and counts how often
// it is asked for the list.
type refusedHandBacks struct {
	source.Source
	mu    sync.Mutex
	asked int
}

func (r *refusedHandBacks) Handoffs(context.Context) (json.RawMessage, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asked++
	return json.RawMessage(`[]`), nil
}

func (r *refusedHandBacks) HandBack(context.Context, string, string) error {
	return errors.New("api: 502")
}

func (r *refusedHandBacks) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.asked
}

// A hand-back that was not taken is read again once. In a room member's app each one started
// another asking of the room's door every ten seconds, for as long as the room's app stood.
func TestAHandBackNotTakenIsReadAgainOnce(t *testing.T) {
	for _, member := range []bool{true, false} {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var ui sync.Mutex // the UI thread: a hand-back and every update run on it
			src := &refusedHandBacks{}
			s := &Store{src: src, ctx: ctx}
			if member {
				s.member = &roomMember{}
			}
			s.update = func(fn func()) {
				ui.Lock()
				defer ui.Unlock()
				fn()
			}
			for range 3 {
				ui.Lock()
				s.handBack("rr-browser", handBackDone)
				ui.Unlock()
				synctest.Wait()
			}
			time.Sleep(time.Minute)
			synctest.Wait()
			if got := src.count(); got != 3 {
				t.Fatalf("a room member's app %v: after 3 hand-backs not taken and a minute the list was asked for %d times, want 3", member, got)
			}
		})
	}
}

// A card an agent handed to the person (owner 12-20): the artifacts icon counts it and says
// it needs you, its row leads the list with the agent's words, its page wears the strip, and
// Done hands it back.
func TestHandedOverCardNeedsYouInArtifacts(t *testing.T) {
	for _, w := range []int{1180, 390} {
		t.Run(itoa(w), func(t *testing.T) {
			s, tt, settle := mergedDockWorld(t, w)
			src := &handoffSource{Source: s.src, back: make(chan [2]string, 2)}
			s.src = src
			before := len(s.dockPending().items)
			front := s.frontWorkspace()
			if front == nil {
				t.Fatal("the fixture has no open workspace")
			}
			list, _ := json.Marshal([]handoff{{CardID: "rr-browser", CardName: "Release notes", WorkspaceID: front.ID, AgentName: "Planner", Reason: "Sign in to GitHub"}})
			s.applyHandoffs(list)
			settle()
			d := s.dockPending()
			if len(d.asks) != 1 || len(d.items) > before {
				t.Fatalf("asks = %d, changed = %d (was %d)", len(d.asks), len(d.items), before)
			}
			for _, a := range d.items {
				if a.ID == "rr-browser" {
					t.Fatal("the handed-over card stands twice in the list")
				}
			}
			label := dockArtifactsLabel(d)
			if want := ", 1 needs you"; label[len(label)-len(want):] != want {
				t.Fatalf("the artifacts icon says %q", label)
			}
			must(t, tt.Click(label))
			settle()
			handoffShot(t, tt, "handoff-list-"+itoa(w))
			if !tt.HasText("needs you · Sign in to GitHub · Planner") {
				t.Fatal("the list has no row for the card that needs the person")
			}
			must(t, tt.Click("Browser: Release notes, needs you, Sign in to GitHub, from Planner"))
			settle()
			if s.item != "rr-browser" {
				t.Fatalf("the row opened %q", s.item)
			}
			handoffShot(t, tt, "handoff-card-"+itoa(w))
			if !tt.HasText("Planner needs you · Sign in to GitHub") {
				t.Fatal("the card's page has no strip")
			}
			must(t, tt.Click("Done, hand back to Planner"))
			settle()
			select {
			case got := <-src.back:
				if got != [2]string{"rr-browser", handBackDone} {
					t.Fatalf("handed back %v", got)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("Done did not hand the card back")
			}
			if s.handoffOf("rr-browser") != nil || tt.HasText("Planner needs you · Sign in to GitHub") {
				t.Fatal("the strip stayed after the card was handed back")
			}
			if n := len(s.dockPending().asks); n != 0 {
				t.Fatalf("%d cards still need the person", n)
			}
		})
	}
}

func TestArtifactWords(t *testing.T) {
	for _, c := range []struct {
		asks, changed int
		want          string
	}{{0, 0, "0 changed"}, {0, 12, "12 changed"}, {1, 12, "1 needs you · 12 changed"}, {2, 0, "2 need you"}} {
		if got := dockArtifactWords(c.asks, c.changed); got != c.want {
			t.Errorf("dockArtifactWords(%d, %d) = %q, want %q", c.asks, c.changed, got, c.want)
		}
	}
}
