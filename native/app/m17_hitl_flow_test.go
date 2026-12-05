package app

import (
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The HITL box's rules on the bar, on the fake desktop (owner 2026-12-05;
// docs/hitl-clear-2026-12-05): a reply tapped or shown in full is read, a
// served workspace's news is not the owner's, the front workspace's is, a
// wait dismissed or a face put off stays away until its reason moves, and
// the cards' ✓ and – write what the machine keeps.

const hitlSince = 1796031000000.0

// hitlAgent sets an agent's phase and its start, on whichever machine holds it.
func hitlAgent(s *Store, id, phase string, since *float64) {
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Snapshot == nil {
			continue
		}
		for w := range m.Snapshot.Workspaces {
			for g := range m.Snapshot.Workspaces[w].Agents {
				if a := &m.Snapshot.Workspaces[w].Agents[g]; a.ID == id {
					a.Phase, a.PhaseSince = phase, since
				}
			}
		}
	}
}

func hitlAt(v float64) *float64 { return &v }

// hitlPump runs what the store's goroutines handed back until ok, or a while.
func hitlPump(updates chan func(), tt *ui.Tester, ok func() bool) {
	for i := 0; i < 100 && !ok(); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		if tt != nil {
			tt.Frame()
		}
	}
}

func hitlSaid(src *m17Fake, what string) func() bool {
	return func() bool { return strings.Contains(strings.Join(src.seen(), "\n"), what) }
}

func hitlHasFace(s *Store, key string) bool {
	for _, f := range s.p6AgentFaces() {
		if p6FaceKey(f) == key {
			return true
		}
	}
	return false
}

func TestHitlRepliedFaceTappedIsRead(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	hitlAgent(s, "rr-checker", "replied", hitlAt(hitlSince))
	tt.Frame()
	pressFace(tt, s.m17.face["rr-checker"])
	tt.Frame()
	hitlPump(updates, tt, hitlSaid(src, "seen rr-checker"))
	if !hitlSaid(src, "seen rr-checker")() {
		t.Fatalf("a reply tapped was not read: %v", src.seen())
	}
	if s.m17.bar == nil || s.m17.bar.ID != "rr-checker" {
		t.Fatalf("no card: %+v", s.m17.bar)
	}
	// The tracker took it: no longer replied. Its face is held while the card is up, and the second tap is its full view.
	hitlAgent(s, "rr-checker", "idle", hitlAt(hitlSince+1))
	tt.Frame()
	if f, ok := s.m17.face["rr-checker"]; !ok || !hitlHasFace(s, "rr-checker") && len(s.m17HeldFaces(s.p6AgentFaces())) == 0 {
		t.Fatalf("the open card's face was not held: %+v", f)
	}
	pressFace(tt, s.m17.face["rr-checker"])
	tt.Frame()
	if s.full != "rr-checker" {
		t.Fatalf("second tap took no full view: full=%q bar=%+v", s.full, s.m17.bar)
	}
}

func TestHitlFullViewReadsAReplyOnlyInView(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	hitlAgent(s, "rr-checker", "replied", hitlAt(hitlSince))
	s.SetWindowFocused(false)
	s.openFull("rr-checker")
	tt.Frame()
	hitlPump(updates, tt, func() bool { return false })
	if hitlSaid(src, "seen rr-checker")() {
		t.Fatalf("a reply in a window behind another was read: %v", src.seen())
	}
	// Brought to the front: read (TerminalOverlay.tsx · pageInView), once.
	s.SetWindowFocused(true)
	tt.Frame()
	hitlPump(updates, tt, hitlSaid(src, "seen rr-checker"))
	tt.Frame()
	if n := strings.Count(strings.Join(src.seen(), "\n"), "seen rr-checker"); n != 1 {
		t.Fatalf("reply read %d times: %v", n, src.seen())
	}
}

func TestHitlInboxServedOutFrontIn(t *testing.T) {
	src := newM17Fake(t)
	s, _, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	s.m17ArtifactsStart()
	hitlPump(updates, nil, func() bool { return s.m17art().ready })
	a := s.m17art()
	if a.cutoff == nil || *a.cutoff != 0 {
		t.Fatalf("the starting point is not the machine's: %v", a.cutoff)
	}
	// Docs Site is a customer's (served): its news is not the owner's.
	for i := range s.Machines[0].Snapshot.Workspaces {
		if ws := &s.Machines[0].Snapshot.Workspaces[i]; ws.ID == "demo-ws-1796031256500-1" {
			ws.Served = true
		}
	}
	s.m17Fold([]m17LogEvent{
		{Type: "note.updated", EntityID: "ds-notes", EntityName: "Docs", WorkspaceID: "demo-ws-1796031256500-1", WorkspaceName: "Docs Site", Actor: "agent", Timestamp: 500},
		// The front workspace's card, on its canvas (rr-planner's note): news.
		{Type: "note.updated", EntityID: "rr-note", EntityName: "release-checklist", WorkspaceID: "demo-ws", WorkspaceName: "Release Room", Actor: "agent", Timestamp: 600},
	})
	inbox := s.m17ArtifactInbox()
	if len(inbox) != 1 || inbox[0].ID != "rr-note" {
		t.Fatalf("inbox %+v: want the front workspace's rr-note only", inbox)
	}
}

func TestHitlArtifactOpenedIsReadAndHeld(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	s.m17ArtifactsStart()
	hitlPump(updates, nil, func() bool { return s.m17art().ready })
	s.m17Event([]byte(`{"type":"note.updated","entityId":"rr-note","entityName":"release-checklist","workspaceId":"demo-ws","workspaceName":"Release Room","actor":"agent","timestamp":700}`))
	hitlPump(updates, tt, func() bool { return len(s.m17ArtifactInbox()) == 1 })
	tt.Frame()
	pressFace(tt, s.m17.face["rr-note"])
	tt.Frame()
	hitlPump(updates, tt, hitlSaid(src, `"id":"rr-note"`))
	if !hitlSaid(src, `marks [{"at":700,"id":"rr-note","kind":"read","what":"item"}]`)() {
		t.Fatalf("the look was not written: %v", src.seen())
	}
	if len(s.m17ArtifactInbox()) != 0 {
		t.Fatalf("still news after a look: %+v", s.m17ArtifactInbox())
	}
	// Held where it stood: the second tap reaches the full view.
	tt.Frame()
	pressFace(tt, s.m17.face["rr-note"])
	tt.Frame()
	if s.item != "rr-note" {
		t.Fatalf("second tap took no full view: item=%q bar=%+v", s.item, s.m17.bar)
	}
	// A restart keeps it read: the machine's rows say so.
	s2 := &Store{}
	a2 := s2.m17art()
	a2.cutoff = hitlAt(0)
	a2.entries["rr-note"] = s.m17art().entries["rr-note"]
	s2.m17FoldBook([]m17LogEvent{{Type: hitlRead, EntityID: "rr-note", Actor: "user", Timestamp: 701, Details: `{"what":"item","at":700}`}})
	if got := m17InboxOf([]m17Artifact{a2.entries["rr-note"]}, a2.hitl, a2.cutoff, map[string]bool{"demo-ws": true}, "demo-ws", map[string]bool{"rr-note": true}, nowMs()); len(got) != 0 {
		t.Fatalf("read on the machine, news again after a restart: %+v", got)
	}
}

func TestHitlOpenItemReadsNews(t *testing.T) {
	src := newM17Fake(t)
	s, _, updates, cancel := runM17(t, src, StopArtifacts)
	defer cancel()
	s.m17ArtifactsStart()
	hitlPump(updates, nil, func() bool { return s.m17art().ready })
	s.m17Fold([]m17LogEvent{{Type: "browser.navigated", EntityID: "rr-browser", EntityName: "Docs", WorkspaceID: "demo-ws", WorkspaceName: "Release Room", Actor: "agent", Timestamp: 900}})
	if len(s.m17ArtifactInbox()) != 1 {
		t.Fatalf("not news: %+v", s.m17ArtifactInbox())
	}
	s.openItem("rr-browser") // a tile's fan, the ARTIFACTS stop, an attachment: every path
	hitlPump(updates, nil, hitlSaid(src, `"id":"rr-browser"`))
	if len(s.m17ArtifactInbox()) != 0 || !hitlSaid(src, `"id":"rr-browser"`)() {
		t.Fatalf("opened, not read: inbox %+v calls %v", s.m17ArtifactInbox(), src.seen())
	}
}

func TestHitlWaitReadAndSnoozeHoldFaces(t *testing.T) {
	src := newM17Fake(t)
	s, _, _, cancel := runM17(t, src, StopAgents)
	defer cancel()
	hitlAgent(s, "rr-planner", "waiting", hitlAt(hitlSince))
	if !hitlHasFace(s, "rr-planner") {
		t.Fatal("a waiting agent has no face")
	}
	s.m17Marks([]hitlMark{hitlMarkRead("wait", "rr-planner", hitlSince)})
	if hitlHasFace(s, "rr-planner") {
		t.Fatal("its wait dismissed, its face stayed")
	}
	// A new wait (its phase started again) brings it back.
	hitlAgent(s, "rr-planner", "waiting", hitlAt(hitlSince+5000))
	if !hitlHasFace(s, "rr-planner") {
		t.Fatal("a new wait did not come back")
	}
	// Put off: away until it runs out, or its reason moves.
	hitlAgent(s, "rr-checker", "replied", hitlAt(hitlSince))
	s.m17Marks([]hitlMark{hitlMarkSnooze("agent", "rr-checker", hitlSince, nowMs())})
	if hitlHasFace(s, "rr-checker") {
		t.Fatal("put off, its face stayed")
	}
	hitlAgent(s, "rr-checker", "replied", hitlAt(hitlSince+1))
	if !hitlHasFace(s, "rr-checker") {
		t.Fatal("a new reply stayed put off")
	}
	s.m17Marks([]hitlMark{{Kind: "snooze", What: "agent", ID: "rr-checker", At: hitlSince + 1, Until: nowMs() - 1}})
	if !hitlHasFace(s, "rr-checker") {
		t.Fatal("a snooze run out still holds the face")
	}
	// An agent with no known start is never held.
	hitlAgent(s, "ds-writer", "waiting", nil)
	s.m17Marks([]hitlMark{hitlMarkRead("wait", "ds-writer", 0)})
	if !hitlHasFace(s, "ds-writer") {
		t.Fatal("an agent with no phase start was held")
	}
}

func TestHitlCardButtons(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	// No reason the buttons can name (its start unknown): no ✓, no –.
	tt.Frame()
	pressFace(tt, s.m17.face["rr-planner"])
	tt.Frame()
	tt.Frame()
	_, read := tt.Find("Mark read")
	_, later := tt.Find("Later")
	if read || later {
		t.Fatal("buttons on a card with no phase start")
	}
	s.m17BarClose()
	// A waiting agent: ✓ dismisses that wait.
	hitlAgent(s, "rr-planner", "waiting", hitlAt(hitlSince))
	tt.Frame()
	pressFace(tt, s.m17.face["rr-planner"])
	tt.Frame()
	tt.Frame()
	if err := tt.Click("Mark read"); err != nil {
		t.Fatalf("no ✓ on the waiting card: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	hitlPump(updates, tt, hitlSaid(src, `"what":"wait"`))
	if !hitlSaid(src, `marks [{"at":1796031000000,"id":"rr-planner","kind":"read","what":"wait"}]`)() {
		t.Fatalf("✓ wrote no wait read: %v", src.seen())
	}
	if s.m17.bar != nil || hitlHasFace(s, "rr-planner") {
		t.Fatalf("after ✓ the card or the face stayed: %+v", s.m17.bar)
	}
	// A reply: – folds the card away and changes nothing; the face stays (owner 12-05).
	hitlAgent(s, "rr-checker", "replied", hitlAt(hitlSince))
	tt.Frame()
	pressFace(tt, s.m17.face["rr-checker"])
	tt.Frame()
	tt.Frame()
	before := len(src.seen())
	if err := tt.Click("Later"); err != nil {
		t.Fatalf("no – on the reply card: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	tt.Frame()
	if s.m17.bar != nil {
		t.Fatalf("– left the card up: %+v", s.m17.bar)
	}
	if !hitlHasFace(s, "rr-checker") {
		t.Fatal("– took the face out of the bar: Later keeps it there")
	}
	if said := src.seen()[before:]; len(said) != 0 {
		t.Fatalf("– told the machine something: %v", said)
	}
}

func TestHitlRemoteFacesAndButtons(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	hitlAgent(s, "nb-triage", "replied", hitlAt(hitlSince))
	hitlAgent(s, "nb-builder", "waiting", hitlAt(hitlSince))
	// Five faces to a page: Docs Site's two quiet, so both of the other machine's are on the first.
	hitlAgent(s, "ds-writer", "idle", nil)
	hitlAgent(s, "ds-editor", "idle", nil)
	tt.Frame()
	if _, ok := s.m17.face[m17RemoteFaceKey("demo-build", "nb-triage")]; !ok {
		t.Fatalf("no face of the other machine's reply: %v", s.p6AgentFaces())
	}
	triage := m17RemoteFaceKey("demo-build", "nb-triage")
	pressFace(tt, s.m17.face[triage])
	tt.Frame()
	hitlPump(updates, tt, hitlSaid(src, "POST demo-build api/terminal/nb-triage/seen"))
	if !hitlSaid(src, "POST demo-build api/terminal/nb-triage/seen")() {
		t.Fatalf("another machine's reply tapped was not read there: %v", src.seen())
	}
	s.m17BarClose()
	tt.Frame()
	builder := m17RemoteFaceKey("demo-build", "nb-builder")
	pressFace(tt, s.m17.face[builder])
	tt.Frame()
	tt.Frame()
	if err := tt.Click("Later"); err != nil {
		t.Fatalf("no – on another machine's card: %v (%q)", err, tt.Texts())
	}
	tt.Frame()
	tt.Frame()
	if s.m17.bar != nil || !hitlHasFace(s, builder) {
		t.Fatalf("– must fold the card and keep the face: card %+v", s.m17.bar)
	}
	if hitlSaid(src, "POST demo-build api/hitl/marks")() {
		t.Fatalf("– wrote to the other machine: %v", src.seen())
	}
}

// hitlRemoteRun is one run of the app reading the other machine's log once.
func hitlRemoteRun(t *testing.T, src *m17Fake) (*Store, *m17RemoteLog, chan func(), func()) {
	t.Helper()
	s, _, updates, cancel := runM17(t, src, StopAgents)
	s.m17RemoteRead("demo-build")
	log := s.m17.remoteLogs["demo-build"]
	hitlPump(updates, nil, func() bool {
		log.mu.Lock()
		defer log.mu.Unlock()
		return !log.at.IsZero()
	})
	return s, log, updates, cancel
}

func hitlRemoteNews(s *Store, id string) bool {
	for _, e := range s.m17RemoteItems() {
		if e.MachineID == "demo-build" && e.ID == id {
			return true
		}
	}
	return false
}

// Another machine's starting point is that machine's (GET api/hitl/cutoff), so
// news from before a restart is still news after it, until it is looked at.
func TestHitlRemoteNewsSurvivesARestart(t *testing.T) {
	src := newM17Fake(t)
	src.remoteCutoff = hitlAt(100)
	src.remoteEvents = []map[string]any{{"type": "note.updated", "entityId": "nb-notes", "entityName": "Build notes",
		"workspaceId": "demo-nightly", "workspaceName": "Nightly Builds", "actor": "agent", "timestamp": 500.0}}

	s1, log1, _, cancel1 := hitlRemoteRun(t, src)
	if log1.cutoffFrom != "machine" || log1.cutoff == nil || *log1.cutoff != 100 {
		t.Fatalf("the starting point is not the machine's: %q %v", log1.cutoffFrom, log1.cutoff)
	}
	if !hitlRemoteNews(s1, "nb-notes") {
		t.Fatalf("no news on the first run: %+v", s1.m17RemoteItems())
	}
	// The book's answer carried it: no second call for the starting point.
	if hitlSaid(src, "GET demo-build "+m17RemoteCutoffRoute)() {
		t.Fatalf("the starting point asked for apart from the book: %v", src.seen())
	}
	cancel1()

	// The app restarts: a new store, the same machine. Unseen news is still there.
	s2, _, updates2, cancel2 := hitlRemoteRun(t, src)
	if !hitlRemoteNews(s2, "nb-notes") {
		t.Fatalf("news from before the restart dropped: %+v", s2.m17RemoteItems())
	}
	// Looked at here: the machine keeps it, so the next run agrees.
	s2.m17RemoteSeen("demo-build", "nb-notes", 500)
	hitlPump(updates2, nil, hitlSaid(src, "POST demo-build api/hitl/marks"))
	if hitlRemoteNews(s2, "nb-notes") {
		t.Fatal("looked at, still news here")
	}
	cancel2()
	s3, _, _, cancel3 := hitlRemoteRun(t, src)
	defer cancel3()
	if hitlRemoteNews(s3, "nb-notes") {
		t.Fatalf("looked at before the restart, news again after it: %+v", s3.m17RemoteItems())
	}
}

// An older machine refuses the ask: the run's own starting point, as before.
func TestHitlRemoteCutoffFallback(t *testing.T) {
	src := newM17Fake(t)
	src.remoteEvents = []map[string]any{{"type": "note.updated", "entityId": "nb-notes", "entityName": "Build notes",
		"workspaceId": "demo-nightly", "workspaceName": "Nightly Builds", "actor": "agent", "timestamp": 500.0}}
	s, log, _, cancel := hitlRemoteRun(t, src)
	defer cancel()
	if log.cutoffFrom != "own" || log.cutoff == nil || *log.cutoff != 500 {
		t.Fatalf("no fallback starting point: %q %v", log.cutoffFrom, log.cutoff)
	}
	// No book there: the starting point was asked for alone, and refused.
	if !hitlSaid(src, "GET demo-build "+m17RemoteCutoffRoute)() {
		t.Fatalf("an older machine was not asked for its starting point: %v", src.seen())
	}
	if hitlRemoteNews(s, "nb-notes") {
		t.Fatal("what was there at the first read came up as news")
	}
}

// The fake is the machine's whole HITL half: a method missing would only show at run time.
var _ source.HitlBook = (*m17Fake)(nil)

// A wait dismissed long ago, past the boot's window of the log, is in the
// machine's book (GET /api/hitl/book): its face stays away after a restart.
func TestHitlBookAtBootHoldsAnOldWait(t *testing.T) {
	src := newM17Fake(t)
	src.book = []map[string]any{{"type": hitlRead, "entityId": "rr-planner", "actor": "user", "timestamp": hitlSince, "details": `{"what":"wait","at":1796031000000}`}}
	s, _, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	hitlAgent(s, "rr-planner", "waiting", hitlAt(hitlSince))
	s.m17ArtifactsStart()
	hitlPump(updates, nil, func() bool { return s.m17art().ready })
	if hitlHasFace(s, "rr-planner") {
		t.Fatal("a wait the machine's book dismissed came back at boot")
	}
}
