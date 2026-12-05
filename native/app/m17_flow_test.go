package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17's flows on a fake desktop: the bar's card over a face, why a card cannot
// start and the trust it asks for, the ARTIFACTS group's inbox, the proof the
// devices stop asks for, and another machine's agent's card.

type m17Fake struct {
	*accountSource
	mu        sync.Mutex
	calls     []string
	events    []map[string]any
	failure   json.RawMessage
	outcome   string
	trusted   *bool
	proved    bool
	cards     string
	answering bool
	jpeg      []byte
	// cutoff is the machine's HITL starting point (GET /api/hitl/cutoff).
	cutoff float64
	// book is this machine's book answer's rows (GET /api/hitl/book).
	book []map[string]any
	// remoteCutoff is another machine's (CallMachine GET api/hitl/cutoff; nil: an older
	// machine, which refuses it and its book), remoteEvents that machine's log, and
	// remoteBook its book's rows, the marks posted there.
	remoteCutoff *float64
	remoteEvents []map[string]any
	remoteBook   []map[string]any
}

func newM17Fake(t *testing.T) *m17Fake {
	// One frame, for the pictures a tile asks for (stillSource's own recipe).
	img := image.NewRGBA(image.Rect(0, 0, 160, 90))
	img.Set(1, 1, color.RGBA{200, 10, 10, 255})
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, nil)
	return &m17Fake{accountSource: &accountSource{fx: loadFixture(t)}, outcome: "trusted", jpeg: buf.Bytes()}
}

func (f *m17Fake) note(s string) {
	f.mu.Lock()
	f.calls = append(f.calls, s)
	f.mu.Unlock()
}

func (f *m17Fake) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// BrowserStill is a page's picture for a workspace tile (WorkspaceTileShot.tsx).
func (f *m17Fake) BrowserStill(context.Context, string) ([]byte, error) {
	f.note("still")
	return f.jpeg, nil
}

func (f *m17Fake) LaunchCheck(context.Context, string) (json.RawMessage, error) {
	return f.failure, nil
}

func (f *m17Fake) TrustFolder(_ context.Context, id string) (json.RawMessage, error) {
	f.note("trust " + id)
	b, _ := json.Marshal(map[string]any{"outcome": f.outcome, "failure": nil})
	return b, nil
}

func (f *m17Fake) SimpleOffer(context.Context, string) (bool, error) { return true, nil }

func (f *m17Fake) UseSimple(_ context.Context, id string) (json.RawMessage, error) {
	f.note("simple " + id)
	return json.RawMessage(`{"ok":true,"restarted":true}`), nil
}

func (f *m17Fake) TrustState(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.trusted == nil {
		return json.RawMessage(`null`), nil
	}
	return json.Marshal(map[string]any{"trusted": *f.trusted})
}

func (f *m17Fake) ProveMachine(context.Context) (bool, error) {
	f.note("prove")
	f.mu.Lock()
	f.proved = true
	f.mu.Unlock()
	return true, nil
}

func (f *m17Fake) QueryEvents(context.Context, map[string]any) ([]json.RawMessage, error) {
	var out []json.RawMessage
	for _, e := range f.events {
		b, _ := json.Marshal(e)
		out = append(out, b)
	}
	return out, nil
}

// TurnSeen, HitlCutoff and HitlMarks are the HITL book's machine half (source.HitlBook).
func (f *m17Fake) TurnSeen(_ context.Context, id string) error {
	f.note("seen " + id)
	return nil
}

func (f *m17Fake) HitlCutoff(context.Context) (float64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cutoff, nil
}

func (f *m17Fake) HitlMarks(_ context.Context, marks []map[string]any) error {
	b, _ := json.Marshal(marks)
	f.note("marks " + string(b))
	return nil
}

func (f *m17Fake) ReadHitlBook(context.Context) (json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return json.Marshal(map[string]any{"cutoff": f.cutoff, "rows": append([]map[string]any{}, f.book...)})
}

// hitlRowsJSON are marks as the rows a machine's book answer carries.
func hitlRowsJSON(body map[string]any) []map[string]any {
	var out []map[string]any
	marks, _ := body["marks"].([]any)
	for _, raw := range marks {
		m, _ := raw.(map[string]any)
		if mark, ok := hitlAsMark(m); ok {
			row := hitlRowsOfMarks([]hitlMark{mark})[0]
			out = append(out, map[string]any{"type": row.Type, "entityId": row.EntityID, "actor": "user", "timestamp": row.Timestamp, "details": row.Details})
		}
	}
	return out
}

func (f *m17Fake) CallMachine(_ context.Context, id, method, route string, body map[string]any) source.MachineAnswer {
	f.note(method + " " + id + " " + route)
	if method == "GET" && strings.HasPrefix(route, "api/watch/cards") {
		if !f.answering {
			return source.MachineAnswer{Status: 0}
		}
		return source.MachineAnswer{Status: 200, Body: json.RawMessage(f.cards)}
	}
	switch {
	case method == "GET" && route == m17RemoteCutoffRoute:
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.remoteCutoff == nil {
			return source.MachineAnswer{Status: 404, Body: json.RawMessage(`{"error":"Not found"}`)}
		}
		b, _ := json.Marshal(map[string]any{"cutoff": *f.remoteCutoff})
		return source.MachineAnswer{Status: 200, Body: b}
	case method == "GET" && route == m17RemoteEventsRoute:
		f.mu.Lock()
		defer f.mu.Unlock()
		b, _ := json.Marshal(map[string]any{"events": append([]map[string]any{}, f.remoteEvents...)})
		return source.MachineAnswer{Status: 200, Body: b}
	case method == "GET" && route == m17RemoteBookRoute:
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.remoteCutoff == nil {
			return source.MachineAnswer{Status: 404, Body: json.RawMessage(`{"error":"Not found"}`)}
		}
		b, _ := json.Marshal(map[string]any{"cutoff": *f.remoteCutoff, "rows": append([]map[string]any{}, f.remoteBook...)})
		return source.MachineAnswer{Status: 200, Body: b}
	case method == "POST" && route == m17RemoteMarksRoute:
		// That machine keeps each mark in its book (main/hitl-marks.ts · recordHitlMarks, readHitlBook).
		f.mu.Lock()
		defer f.mu.Unlock()
		f.remoteBook = append(f.remoteBook, hitlRowsJSON(body)...)
	}
	return source.MachineAnswer{Status: 200, Body: json.RawMessage(`{"ok":true}`)}
}

// runM17 brings a store up on the fake until machines are read.
func runM17(t *testing.T, src *m17Fake, stop Stop) (*Store, *ui.Tester, chan func(), func()) {
	t.Helper()
	// A hang detector, not a budget (see newCardsRig).
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second*testSlow)
	updates := make(chan func(), 256)
	s := &Store{stop: stop}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	settle := func() {
		deadline := time.Now().Add(5 * time.Second * testSlow)
		for time.Now().Before(deadline) {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(20 * time.Millisecond):
				if len(s.Machines) > 1 && s.Machines[0].Snapshot != nil && s.Machines[1].Snapshot != nil {
					if len(updates) == 0 {
						return
					}
				}
			}
		}
	}
	settle()
	return s, ui.NewTester(s.View, 1400, 900), updates, cancel
}

// pressFace taps the middle of a face the bar (or a machine's screen) drew.
func pressFace(tt *ui.Tester, f rect) {
	tt.ClickAt(float32(f.X+f.W/2), float32(f.Y+HeaderH+f.H/2))
}

func TestM17BarCardOpensOnAFace(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	pump := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(30 * time.Millisecond):
				return
			}
		}
	}
	if !tt.HasText("Planner") {
		t.Fatalf("no crew on the stage: %q", tt.Texts())
	}
	pressFace(tt, s.m17.face["rr-planner"])
	tt.Frame()
	pump()
	tt.Frame()
	if s.m17.bar == nil || s.m17.bar.ID != "rr-planner" {
		t.Fatalf("card not open: %+v", s.m17.bar)
	}
	// A waiting agent's card carries its menu (BarWaitCard).
	if !tt.HasText("NEEDS YOU") && !tt.HasText("Planner") {
		t.Fatalf("card drew nothing: %q", tt.Texts())
	}
	// A second tap on the face goes to its full view.
	pressFace(tt, s.m17.face["rr-planner"])
	tt.Frame()
	if s.full != "rr-planner" {
		t.Fatalf("second tap took no full view: card=%+v full=%q", s.m17.bar, s.full)
	}
}

func TestM17CardSaysWhyItCannotStart(t *testing.T) {
	src := newM17Fake(t)
	// agents:launch-check answers the failure itself (main/index.ts · checkLaunch).
	src.failure = json.RawMessage(`{"kind":"folder-untrusted","why":"Claude has not been told to trust /Users/drej","fix":"Trust the folder.","blocked":true,"exitCode":null,"lastLines":["line"],"at":1}`)
	// Planner is not running, as the machine reads it.
	for wi := range src.fx.Machines[0].Snapshot.Workspaces {
		ws := &src.fx.Machines[0].Snapshot.Workspaces[wi]
		for ai := range ws.Agents {
			if ws.Agents[ai].ID == "rr-planner" {
				ws.Agents[ai].Phase = "offline"
			}
		}
	}
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	s.card = "rr-planner"
	for i := 0; i < 50 && s.m17.failure["rr-planner"] == nil; i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	tt.Frame()
	if s.m17.failure["rr-planner"] == nil {
		t.Fatalf("no failure asked of the card")
	}
	if !tt.HasText("Claude has not been told to trust /Users/drej") || !tt.HasText("Trust this folder") {
		t.Fatalf("card does not say why: %q", tt.Texts())
	}
	if err := tt.Click("Trust this folder"); err != nil {
		t.Fatalf("no Trust this folder: %v", err)
	}
	for i := 0; i < 50 && !strings.Contains(strings.Join(src.seen(), " "), "trust rr-planner"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "trust rr-planner") {
		t.Fatalf("trust was not asked: %v", src.seen())
	}
}

func TestM17TurnRefusedOffersSimpleMode(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	act := s.Activity["rr-planner"]
	act.Phase = "replied"
	act.Reply = ptr("API Error: 400 bad request")
	s.Activity["rr-planner"] = act
	s.card = "rr-planner"
	for i := 0; i < 40; i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
		if tt.HasText("Use simple mode") {
			break
		}
	}
	if !tt.HasText("The model service refused this request.") {
		t.Fatalf("no refusal: %q", tt.Texts())
	}
	if err := tt.Click("Use simple mode"); err != nil {
		t.Fatalf("no simple mode button: %v", err)
	}
	for i := 0; i < 50 && !strings.Contains(strings.Join(src.seen(), " "), "simple rr-planner"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "simple rr-planner") {
		t.Fatalf("simple mode was not asked: %v", src.seen())
	}
}

func TestM17ArtifactInboxInTheBar(t *testing.T) {
	src := newM17Fake(t)
	src.events = []map[string]any{{"type": "note.created", "entityId": "rr-note", "entityName": "release-checklist",
		"workspaceId": "demo-ws-1796031256500-1", "workspaceName": "Docs Site", "actor": "agent", "timestamp": 1000.0}}
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	for i := 0; i < 60 && !s.m17art().ready; i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	// A change that lands after the boot read is news (hitl-artifacts.ts · the cutoff).
	s.m17Event(json.RawMessage(`{"type":"note.created","entityId":"rr-note","entityName":"release-checklist",
	 "workspaceId":"demo-ws-1796031256500-1","workspaceName":"Docs Site","actor":"agent","timestamp":2000}`))
	for i := 0; i < 60 && len(s.m17ArtifactInbox()) == 0; i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if inbox := s.m17ArtifactInbox(); len(inbox) != 1 || inbox[0].ID != "rr-note" {
		t.Fatalf("inbox %+v", inbox)
	}
	tt.Frame()
	pressFace(tt, s.m17.face["rr-note"])
	tt.Frame()
	if s.m17.bar == nil || s.m17.bar.ID != "rr-note" {
		t.Fatalf("no item card: %+v", s.m17.bar)
	}
	if err := tt.Click("OPEN"); err != nil {
		t.Fatalf("no OPEN: %v", err)
	}
	tt.Frame()
	if s.item != "rr-note" {
		t.Fatalf("OPEN took no full view: %q", s.item)
	}
}

func TestM17DevicesAskForTheProof(t *testing.T) {
	src := newM17Fake(t)
	no := false
	src.trusted = &no
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	for i := 0; i < 60 && !tt.HasText("Sign in again at auth.cookrew.dev to see your other machines"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	if !tt.HasText("Sign in again at auth.cookrew.dev to see your other machines") {
		t.Fatalf("no proof row: %q", tt.Texts())
	}
	if err := tt.Click("Sign in again at auth.cookrew.dev to see your other machines"); err != nil {
		t.Fatalf("no button: %v", err)
	}
	for i := 0; i < 50 && !strings.Contains(strings.Join(src.seen(), " "), "prove"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "prove") {
		t.Fatalf("proof not asked: %v", src.seen())
	}
	_ = s
}

func TestM17RemoteAgentsCard(t *testing.T) {
	src := newM17Fake(t)
	src.answering = true
	src.cards = `{"cards":[{"id":"nb-builder","name":"Builder","preset":"codex","orch":false,
	 "workspace":{"id":"demo-nightly","name":"Nightly Builds"},"status":"working","word":"working",
	 "words":{"text":"Building the nightly","tone":"working"},"about":null,"choice":null,"items":[],"browsers":1,"notes":2}],
	 "workspaces":[{"id":"demo-nightly","name":"Nightly Builds","active":true,"agents":2,"waiting":0,"working":1,"done":0}],"platform":"linux"}`
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt.Frame()
	tt.Frame()
	pressFace(tt, s.m17.face["nb-builder"])
	for i := 0; i < 60 && (s.m17.remote == nil || s.m17.remote.card() == nil); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	tt.Frame()
	if s.m17.remote == nil || s.m17.remote.card() == nil {
		t.Fatalf("no remote card: %+v", s.m17.remote)
	}
	if !tt.HasText("Building the nightly") || !tt.HasText("Builder") {
		t.Fatalf("card says nothing: %q", tt.Texts())
	}
	// Its words go to that machine.
	s.m17.remote.draft = "ship it"
	s.m17RemoteReply()
	for i := 0; i < 60 && !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/terminal/nb-builder/input"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/terminal/nb-builder/input") {
		t.Fatalf("reply went nowhere: %v", src.seen())
	}
	// Stop, while it works.
	if err := tt.Click("rm-card"); err == nil {
		// the card itself is no button
	}
	tt.Frame()
	if err := tt.Click("Stop Builder"); err != nil {
		t.Fatalf("no Stop: %v", err)
	}
	for i := 0; i < 60 && !strings.Contains(strings.Join(src.seen(), " "), "stop"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/watch/card/nb-builder/stop") {
		t.Fatalf("stop went nowhere: %v", src.seen())
	}
}

// Stop under another machine's card, held as a line comes up ahead of it on
// the stage (press_across_frames_test.go): the stop still goes.
func TestM17RemoteStopHeldAcrossALine(t *testing.T) {
	src := newM17Fake(t)
	src.answering = true
	src.cards = `{"cards":[{"id":"nb-builder","name":"Builder","preset":"codex","orch":false,
	 "workspace":{"id":"demo-nightly","name":"Nightly Builds"},"status":"working","word":"working",
	 "words":{"text":"Building the nightly","tone":"working"},"about":null,"choice":null,"items":[],"browsers":1,"notes":2}],
	 "workspaces":[{"id":"demo-nightly","name":"Nightly Builds","active":true,"agents":2,"waiting":0,"working":1,"done":0}],"platform":"linux"}`
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt.Frame()
	tt.Frame()
	pressFace(tt, s.m17.face["nb-builder"])
	for i := 0; i < 60*int(testSlow) && (s.m17.remote == nil || s.m17.remote.card() == nil || !tt.HasText("Stop Builder")); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	tt.Frame()
	heldAcross(t, tt, "Stop Builder", func() { s.Err = "Cannot read workspaces" })
	for i := 0; i < 60*int(testSlow) && !strings.Contains(strings.Join(src.seen(), " "), "/stop"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/watch/card/nb-builder/stop") {
		t.Fatalf("stop went nowhere: %v", src.seen())
	}
}

// Stop pressed while the card's reply is still on its way: it goes too
// (RemotePickCard.tsx: the reply's inFlight and Stop's deliver are apart).
func TestM17RemoteStopWhileReplying(t *testing.T) {
	src := newM17Fake(t)
	src.answering = true
	src.cards = `{"cards":[{"id":"nb-builder","name":"Builder","preset":"codex","orch":false,
	 "workspace":{"id":"demo-nightly","name":"Nightly Builds"},"status":"working","word":"working",
	 "words":{"text":"Building the nightly","tone":"working"},"about":null,"choice":null,"items":[],"browsers":1,"notes":2}],
	 "workspaces":[{"id":"demo-nightly","name":"Nightly Builds","active":true,"agents":2,"waiting":0,"working":1,"done":0}],"platform":"linux"}`
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt.Frame()
	tt.Frame()
	pressFace(tt, s.m17.face["nb-builder"])
	for i := 0; i < 60*int(testSlow) && (s.m17.remote == nil || s.m17.remote.card() == nil || !tt.HasText("Stop Builder")); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	// The reply goes, and its answer is not read yet: the store still has it in flight.
	s.m17.remote.draft = "ship it"
	s.m17RemoteReply()
	if !s.m17.remote.busy {
		t.Fatal("the reply is not in flight")
	}
	tt.Frame()
	if err := tt.Click("Stop Builder"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 60*int(testSlow) && !strings.Contains(strings.Join(src.seen(), " "), "/stop"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/watch/card/nb-builder/stop") {
		t.Fatalf("Stop was swallowed by the reply in flight: %v", src.seen())
	}
}

func TestM17WorkspaceTileShowsThePage(t *testing.T) {
	src := newM17Fake(t)
	s, tt, updates, cancel := runM17(t, src, StopWorkspaces)
	defer cancel()
	// demo-ws's newest is a browser: its tile asks for the page's picture.
	for i := 0; i < 80; i++ {
		tt.Frame()
		if sh := s.m17.shots["rr-phone"]; sh != nil && sh.img != nil {
			break
		}
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	sh := s.m17.shots["rr-phone"]
	if sh == nil || sh.img == nil {
		t.Fatalf("no picture asked for the tile: %+v (calls %v)", sh, src.seen())
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "still") {
		t.Fatalf("the still was not asked: %v", src.seen())
	}
	tt.Frame()
	if !tt.HasText("Release Room") {
		t.Fatalf("tiles not drawn: %q", tt.Texts())
	}
}

// The console's "a newer build is out" line, over the sign-in page (the only
// page with nothing else to wait for).
func TestM17NewerBuildLine(t *testing.T) {
	reg := consoletest.NewRegistry(t)
	p := loadConsole(t, reg, &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("Your machines and their agents, from any browser.") })
	if p.tt.HasText("A newer console is ready.") {
		t.Fatal("a line with nothing newer")
	}
	p.app.newer.newer = true
	p.tt.Frame()
	if !p.tt.HasText("A newer console is ready.") || !p.tt.HasText("Update") {
		t.Fatalf("no line: %q", p.tt.Texts())
	}
	p.click(t, "Update")
	p.tt.Frame()
	if !p.tt.HasText("Updating…") {
		t.Fatalf("Update did not say so: %q", p.tt.Texts())
	}
}

// The account menu's notifications: push off at the registry draws nothing;
// on, the browsers the account tells, and Remove takes one off.
func TestM17PushInTheAccountMenu(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(i * 5)
	}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": flowMac, "grant": "the-pass"})
	reg := consoletest.NewRegistry(t)
	reg.Macs[flowMac] = mac
	kept, pending, keys := &console.MemKV{}, &console.MemKV{}, &console.MemDevices{}
	p := loadConsole(t, reg, kept, pending, keys, console.DevicesRoute)
	p.until(t, "the sign-in page", func() bool { return p.tt.HasText("Sign in") })
	p.click(t, "Sign in")
	p.until(t, "the trip to the auth host", func() bool { return strings.HasPrefix(p.went1(), reg.AuthOrigin+"/authorize") })
	p = loadConsole(t, reg, kept, pending, keys, backTo(reg, p.went1()))
	p.until(t, "the Devices level", func() bool { return p.tt.HasText("Devices") })

	// Push off at the registry: nothing about notifications in the menu.
	p.click(t, "Account @drej")
	tt := p.tt
	if tt.HasText("Turn on notifications") || tt.HasText("This browser cannot show Cookrew’s notifications.") {
		t.Fatalf("push off drew something: %q", tt.Texts())
	}
	// A key, and one browser the account tells: the next opening asks again.
	var raw [65]byte
	raw[0] = 0x04
	for i := 1; i < len(raw); i++ {
		raw[i] = byte(i * 3)
	}
	created := float64(1764532800000) // 2026-12-01T00:00:00Z
	reg.Mu.Lock()
	reg.Push.Off, reg.Push.Key = false, base64.RawURLEncoding.EncodeToString(raw[:])
	reg.Push.Rows = []map[string]any{{"id": "sub-1", "label": "iPhone · Safari", "createdAt": created, "here": false}}
	reg.Mu.Unlock()
	p.click(t, "Account @drej") // close it
	p.click(t, "Account @drej") // and open it again
	line := "iPhone · Safari · since " + m17ISODate(created)
	p.until(t, "the account's browsers", func() bool { return p.tt.HasText(line) })
	// This page is not a browser with a worker: it says so, and offers no press.
	if !p.tt.HasText("This browser cannot show Cookrew’s notifications.") {
		t.Fatalf("no line about this browser: %q", p.tt.Texts())
	}
	p.click(t, "Remove")
	p.until(t, "the row gone", func() bool { return !p.tt.HasText(line) })
	reg.Mu.Lock()
	left := len(reg.Push.Rows)
	reg.Mu.Unlock()
	if left != 0 {
		t.Fatalf("Remove left the row at the registry: %d", left)
	}
}

// Another machine's agent in the bar's groups: its face, its read-only card
// "in <workspace> · on <machine>", Open going there, and a second press too.
func TestM17BarRemoteFaces(t *testing.T) {
	src := newM17Fake(t)
	// The Build Server's builder wants the owner.
	for wi := range src.fx.Machines[1].Snapshot.Workspaces {
		ws := &src.fx.Machines[1].Snapshot.Workspaces[wi]
		for ai := range ws.Agents {
			if ws.Agents[ai].ID == "nb-builder" {
				ws.Agents[ai].Phase = "waiting"
			}
		}
	}
	s, tt, updates, cancel := runM17(t, src, StopAgents)
	defer cancel()
	opened := ""
	s.OpenMachine = func(id string) { opened = id }
	key := m17RemoteFaceKey("demo-build", "nb-builder")
	for i := 0; i < 60; i++ {
		tt.Frame()
		if s.m17.faceSeen[key] {
			break
		}
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !s.m17.faceSeen[key] {
		t.Fatalf("no face of the Build Server's agent: %q", tt.Texts())
	}
	tt.Frame()
	if err := tt.Click("Builder, needs you, in Nightly Builds, on Build Server"); err != nil {
		t.Fatalf("no face to press: %v", err)
	}
	tt.Frame()
	if s.m17.bar == nil || s.m17.bar.Machine != "demo-build" {
		t.Fatalf("no remote card: %+v", s.m17.bar)
	}
	if !tt.HasText("in Nightly Builds · on Build Server") || !tt.HasText("Open on Build Server") {
		t.Fatalf("card does not say where: %q", tt.Texts())
	}
	// Open goes into that machine (the desktop's door, when it has one).
	if err := tt.Click("Open on Build Server"); err != nil {
		t.Fatalf("no Open: %v", err)
	}
	if opened != "demo-build" {
		t.Fatalf("Open went nowhere: %q", opened)
	}
	// The face again: opens its card, and the press after that closes it and
	// goes into the machine (BarGroups.tsx · tapRemote).
	opened = ""
	tt.Frame()
	if err := tt.Click("Builder, needs you, in Nightly Builds, on Build Server"); err != nil {
		t.Fatalf("no face to press again: %v", err)
	}
	tt.Frame()
	if s.m17.bar == nil {
		t.Fatal("the face did not open its card again")
	}
	if err := tt.Click("Builder, needs you, in Nightly Builds, on Build Server"); err != nil {
		t.Fatalf("no face for the second press: %v", err)
	}
	tt.Frame()
	if s.m17.bar != nil {
		t.Fatalf("second press kept the card: %+v", s.m17.bar)
	}
	if opened != "demo-build" {
		t.Fatalf("second press went nowhere: %q", opened)
	}
}

// The setup screen's own palette: its pane opens on phosphor, and asking for
// the app's skin again reopens it (SetupScreen.tsx · PHOSPHOR).
func TestM17SetupScreenPalette(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	src := newM17Fake(t)
	s := &Store{ctx: ctx, src: src, keys: make(chan termKeys, 8), update: func(fn func()) { fn() }}
	k := InkOf("ink", false)
	phosphor := TermTheme(m17SetupScreen, false)
	ink := TermTheme("ink", false)
	// SetupScreen.tsx · PHOSPHOR, not the Phosphor skin's terminal.
	if phosphor.Background != ui.Hex("#14110a") || phosphor.Foreground != ui.Hex("#e9b949") || phosphor.Palette[2] != ui.Hex("#4e9a06") {
		t.Fatalf("the setup palette: %+v", phosphor)
	}
	if phosphor.Background == ink.Background {
		t.Fatal("the setup palette is the app's")
	}
	t1 := s.termOfSkin(&FleetAgent{ID: "setup-1"}, k, m17SetupScreen)
	if t1.skin != m17SetupScreen {
		t.Fatalf("the setup pane is not phosphor: %q", t1.skin)
	}
	if t1.Scr == nil {
		t.Skipf("no terminal screen here: %v", t1.Err)
	}
	// The app's own view of the same terminal asks for its skin, and gets a new screen.
	t2 := s.termOf(&FleetAgent{ID: "setup-1"}, k)
	if t2.skin == m17SetupScreen {
		t.Fatal("the app's view kept the phosphor")
	}
}

// The SECURITY tab's sign-in links: what the account links, what it could, and
// REMOVE going to the registry's unlink under the account's password
// (LinkRows.tsx).
func TestM17SecurityLinks(t *testing.T) {
	links := []any{map[string]any{"provider": "github", "login": "fixture-dev", "linkedAt": 1.7e12, "paused": false}}
	unlinked := ""
	f := &accountFixture{handle: func(channel string, args []json.RawMessage) any {
		switch channel {
		case "account:status":
			return map[string]any{"username": "fixture", "displayName": "Fixture Person", "locked": false, "unlockBy": "password", "requests": 0, "touchId": map[string]any{"available": false, "on": false}}
		case "account:profile":
			return ok(map[string]any{"username": "fixture", "displayName": "Fixture Person", "devices": []any{},
				"links": links, "email": map[string]any{"address": "me@example.com", "via": "github", "verifiedAt": 1.7e12}})
		case "account:oauthProviders":
			return []any{map[string]any{"id": "github", "label": "GitHub", "device": true}, map[string]any{"id": "google", "label": "Google", "device": false}}
		case "account:factors":
			return ok(map[string]any{"totp": false, "mustChangePassword": false, "registry": "https://cookrew.dev", "passkeys": []any{}})
		case "account:oauthUnlink":
			if a := arg(args, 0); a["provider"] != "github" || a["current"] != "the password" {
				t.Errorf("unlink %v", a)
			}
			unlinked = "github"
			links = nil
			return ok(nil)
		case "hitl:book":
			return map[string]any{"cutoff": 0, "rows": []any{}}
		case "hitl:cutoff":
			// And its starting point (m17_artifacts.go · m17MachineCutoff).
			return 0
		case "events:query":
			return []any{}
		}
		t.Errorf("unexpected %s", channel)
		return nil
	}}
	h := newAccountHarness(t, f)
	h.wait("fixture")
	h.click(avatarTitle("fixture", 0))
	h.click("SECURITY")
	// The link, its login, the one it could add, and the verified email.
	h.wait("GitHub · fixture-dev")
	h.wait("Sign in with Google")
	h.wait("me@example.com")
	h.wait("Verified by GitHub")
	// REMOVE asks for the account's password, and the call carries it.
	h.click("REMOVE")
	h.wait("Type your password to unlink GitHub.")
	h.typeInto("account password", "the password")
	h.click("CONTINUE")
	for i := 0; i < 100 && unlinked == ""; i++ {
		select {
		case fn := <-h.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if unlinked != "github" {
		t.Fatalf("the unlink did not go: %q", unlinked)
	}
}

// Send on another machine's card, pressed as the card's answer brings its pages:
// the words still go (press_across_frames_test.go).
func TestM17RemoteSendAsThePagesCome(t *testing.T) {
	src := newM17Fake(t)
	src.answering = true
	src.cards = `{"cards":[{"id":"nb-builder","name":"Builder","preset":"codex","orch":false,
	 "workspace":{"id":"demo-nightly","name":"Nightly Builds"},"status":"idle","word":"idle",
	 "words":{"text":"Done","tone":"done"},"about":null,"choice":null,"items":[],"browsers":0,"notes":0}],
	 "workspaces":[{"id":"demo-nightly","name":"Nightly Builds","active":true,"agents":2,"waiting":0,"working":0,"done":1}],"platform":"linux"}`
	s, tt, updates, cancel := runM17(t, src, StopDevices)
	defer cancel()
	tt.Frame()
	tt.Frame()
	pressFace(tt, s.m17.face["nb-builder"])
	for i := 0; i < 60*int(testSlow) && (s.m17.remote == nil || s.m17.remote.card() == nil); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
		tt.Frame()
	}
	card := s.m17.remote.card()
	if card == nil {
		t.Fatal("no remote card")
	}
	s.m17.remote.draft = "ship it"
	tt.Frame()
	heldAcross(t, tt, "Send", func() {
		card.Items = append(card.Items, RemoteItem{ID: "nb-page", Kind: "browser", Title: "Nightly log"})
	})
	for i := 0; i < 60*int(testSlow) && !strings.Contains(strings.Join(src.seen(), " "), "/input"); i++ {
		select {
		case fn := <-updates:
			fn()
		case <-time.After(20 * time.Millisecond):
		}
	}
	if !strings.Contains(strings.Join(src.seen(), " "), "POST demo-build api/terminal/nb-builder/input") {
		t.Fatalf("the press on Send was lost: %v", src.seen())
	}
}
