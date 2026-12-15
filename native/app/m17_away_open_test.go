package app

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The bar's card of ANOTHER workspace's agent (BarAwayCard): its Open, or the
// face tapped again, goes to that agent in its own workspace — the workspace
// switched to AND the agents level showing it, the agent in full, as the
// renderer's jump does (BarGroups.tsx · goTo → canvas-ui.ts · jumpToNode →
// zoom-store.ts · jumpTo('agent')). It used to switch the front workspace and
// leave the agents level drawing the old crew: `s.open` never moved.

const awayWS = "demo-ws-1796031256500-1" // Docs Site, in the fixture: ds-writer waits there

// m17SwitchFake is the M17 fake whose workspace switch is answered: the
// canvas read after it is the one switched to.
type m17SwitchFake struct {
	*m17Fake
	active string
}

func (f *m17SwitchFake) SwitchWorkspace(_ context.Context, id string) (json.RawMessage, error) {
	f.note("switch " + id)
	f.mu.Lock()
	f.active = id
	f.mu.Unlock()
	return json.Marshal(WorkspaceList{ActiveID: id})
}

func (f *m17SwitchFake) Workspace(ctx context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	active := f.active
	f.mu.Unlock()
	if active != awayWS {
		return f.m17Fake.Workspace(ctx)
	}
	return json.RawMessage(`{"name":"Docs Site","nodes":[` +
		`{"id":"ds-writer","kind":"terminal","name":"Writer"},{"id":"ds-editor","kind":"terminal","name":"Editor"}]}`), nil
}

func runAway(t *testing.T) (*Store, *ui.Tester, *m17SwitchFake, func(), func()) {
	t.Helper()
	fake := &m17SwitchFake{m17Fake: newM17Fake(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second*testSlow)
	updates := make(chan func(), 256)
	s := &Store{stop: StopAgents}
	s.Run(ctx, fake, func(fn func()) { updates <- fn })
	pump := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(40 * time.Millisecond * testSlow):
				return
			}
		}
	}
	pump()
	// The crew was reached through its tile's door, as the owner does: the
	// agents level draws `s.open`, not whichever workspace is in front.
	if front := s.frontWorkspace(); front != nil {
		s.open = front.ID
	}
	// Drawn once: the bar lays out its faces, and its artifact log starts.
	tt := ui.NewTester(s.View, 1400, 900)
	tt.Frame()
	for i := 0; i < 60 && !s.m17art().ready; i++ {
		pump()
	}
	tt.Frame()
	return s, tt, fake, pump, cancel
}

func assertAtAwayAgent(t *testing.T, s *Store, fake *m17SwitchFake, agent string) {
	t.Helper()
	switched := false
	for _, call := range fake.seen() {
		if call == "switch "+awayWS {
			switched = true
		}
	}
	if !switched {
		t.Fatalf("no switch to %s: %q", awayWS, fake.seen())
	}
	if ws := s.openWorkspace(); ws == nil || ws.ID != awayWS {
		t.Fatalf("the agents level still draws %+v, want %s", ws, awayWS)
	}
	if s.stop != StopAgents || s.full != agent {
		t.Fatalf("not at %s in full: stop=%v full=%q", agent, s.stop, s.full)
	}
	if a, _ := s.fullAgent(); a == nil || a.ID != agent {
		t.Fatalf("the full view finds no %s: %+v", agent, a)
	}
	// Its canvas is the loaded one: the stage opens its terminal, not "not in this workspace".
	if !s.p6Local(agent) {
		t.Fatalf("the loaded canvas has no %s: the stage says it is elsewhere", agent)
	}
}

func TestM17AwayAgentOpenGoesToItsWorkspace(t *testing.T) {
	s, tt, fake, pump, cancel := runAway(t)
	defer cancel()
	if front := s.frontWorkspace(); front == nil || front.ID == awayWS {
		t.Fatalf("fixture: the away workspace is in front: %+v", front)
	}
	pressFace(tt, s.m17.face["ds-writer"])
	tt.Frame()
	if b := s.m17.bar; b == nil || b.ID != "ds-writer" || !b.Away {
		t.Fatalf("no away card: %+v", b)
	}
	if err := tt.Click("Open in Docs Site"); err != nil {
		t.Fatalf("no Open: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	pump()
	tt.Frame()
	assertAtAwayAgent(t, s, fake, "ds-writer")
}

func TestM17AwayAgentSecondTapGoesToItsWorkspace(t *testing.T) {
	s, tt, fake, pump, cancel := runAway(t)
	defer cancel()
	face := s.m17.face["ds-writer"]
	pressFace(tt, face)
	tt.Frame()
	pressFace(tt, face)
	tt.Frame()
	pump()
	tt.Frame()
	assertAtAwayAgent(t, s, fake, "ds-writer")
}

func TestM17AwayArtifactOpenGoesToItsWorkspace(t *testing.T) {
	s, _, fake, pump, cancel := runAway(t)
	defer cancel()
	s.m17Event(json.RawMessage(`{"type":"note.created","entityId":"ds-away-note","entityName":"style-guide",
	 "workspaceId":"` + awayWS + `","workspaceName":"Docs Site","actor":"agent","timestamp":2000}`))
	pump()
	if _, ok := s.m17ArtifactByID("ds-away-note"); !ok {
		t.Fatal("fixture: the bar does not know the away artifact")
	}
	s.m17BarGoTo("item", "ds-away-note", true)
	pump()
	// Not on the fixture's canvas, so it does not open: the workspace the artifact
	// lives in is the one in front, on its Agents page (the artifacts page is gone).
	if s.stop != StopAgents {
		t.Fatalf("not at the Agents page: %v", s.stop)
	}
	if ws := s.openWorkspace(); ws == nil || ws.ID != awayWS {
		t.Fatalf("the artifacts level still draws %+v", ws)
	}
	if calls := fake.seen(); len(calls) == 0 || calls[len(calls)-1] != "switch "+awayWS {
		t.Fatalf("no switch to %s: %q", awayWS, calls)
	}
}

func TestChatAwayAvatarNeedsOpenWorkspaceConfirmation(t *testing.T) {
	s, tt, fake, pump, cancel := runAway(t)
	defer cancel()
	s.chatForce, s.shell.chatTour = true, "done"
	settle(tt)
	pressFace(tt, s.m17.face["ds-editor"])
	settle(tt)
	if s.openWorkspace().ID == awayWS || s.full != "" || !tt.HasText("Open workspace") {
		t.Fatalf("outside agent must show the workspace confirmation without navigating: %q", tt.Texts())
	}
	if tt.HasText("Open in Docs Site") || tt.HasText("Later") {
		t.Fatal("the workspace confirmation exposes the old card actions")
	}
	must(t, tt.Click("Open workspace"))
	pump()
	settle(tt)
	if s.openWorkspace().ID != awayWS || s.full != "" || s.m17.bar != nil || s.slips.flash != "ds-editor" {
		t.Fatalf("did not navigate to the reply in the destination: %q", tt.Texts())
	}
	for _, call := range fake.seen() {
		if call == "seen ds-editor" {
			t.Fatal("navigation marked the other workspace's reply read")
		}
	}
}
