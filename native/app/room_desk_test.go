package app

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// deskRoom is a room's page and its action route: lines and task snapshots as
// the sandbox would keep them, every action recorded.
type deskRoom struct {
	*accountSource
	mu      sync.Mutex
	collab  bool
	msgs    []map[string]any
	actions []source.RoomAction
	fail    []string // the next actions' refusals, in order ("" lets one through)
	seen    map[string]source.RoomMessage
	tasks   map[string]*source.RoomTask
	at      float64
}

func newDeskRoom(fx Fixture) *deskRoom {
	return &deskRoom{accountSource: &accountSource{fx: fx}, seen: map[string]source.RoomMessage{}, tasks: map[string]*source.RoomTask{}, at: 1796000000000}
}

func (d *deskRoom) add(user, role, text string, extra map[string]any) source.RoomMessage {
	d.at += 60000
	m := map[string]any{"id": float64(len(d.msgs) + 1), "at": d.at, "author": map[string]any{"username": user, "role": role}, "text": text}
	for k, v := range extra {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	var raw any
	json.Unmarshal(b, &raw)
	d.msgs = append(d.msgs, raw.(map[string]any))
	out, _ := p7ParseRoomMessage(raw)
	return out
}

func (d *deskRoom) snapshot(t *source.RoomTask) source.RoomMessage {
	copy := *t
	return d.add(shownOr(t.AgentName, "agent"), "agent", "", map[string]any{"task": &copy})
}

func (d *deskRoom) RoomCall(_ context.Context, method, path string, _ any) (int, json.RawMessage) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if method == "GET" && path == "/api/room" {
		b, _ := json.Marshal(map[string]any{"owner": "lin", "workspace": "Book club", "state": "open", "cardId": "scout-1",
			"members": []any{map[string]any{"username": "lin", "role": "owner"}, map[string]any{"username": "lan", "role": "member"}},
			"present": []any{"lan"}, "agent": map[string]any{"name": "Scout"}, "collab": map[string]any{"on": d.collab},
			"workAgents": []any{map[string]any{"id": "web", "name": "Web Agent", "status": "idle"}, map[string]any{"id": "doc", "name": "Doc Agent", "status": "idle"}}})
		return 200, b
	}
	if method == "GET" && strings.HasPrefix(path, "/api/room/messages") {
		after, _ := strconv.Atoi(strings.TrimPrefix(path, "/api/room/messages?after="))
		var out []any
		for _, m := range d.msgs {
			if int(m["id"].(float64)) > after {
				out = append(out, m)
			}
		}
		b, _ := json.Marshal(map[string]any{"messages": out})
		return 200, b
	}
	return 404, json.RawMessage(`{"error":"not_found"}`)
}

func (d *deskRoom) ChatAction(_ context.Context, _ string, a source.RoomAction) (source.ChatAnswer[source.RoomMessage], error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.actions = append(d.actions, a)
	if len(d.fail) > 0 {
		word := d.fail[0]
		d.fail = d.fail[1:]
		if word == "offline" {
			return source.ChatAnswer[source.RoomMessage]{}, context.DeadlineExceeded
		}
		if word != "" {
			return source.ChatAnswer[source.RoomMessage]{Error: word}, nil
		}
	}
	if m, ok := d.seen[a.RequestID]; ok {
		return source.ChatAnswer[source.RoomMessage]{OK: true, Value: m}, nil // a request id is taken once
	}
	var m source.RoomMessage
	switch a.Kind {
	case "record":
		m = d.add("lin", "owner", a.Text, map[string]any{"thought": true, "replyTo": a.ReplyTo})
	case "start":
		t := &source.RoomTask{ID: "task-" + strconv.Itoa(len(d.tasks)+1), Revision: 1, State: taskQueued, SourceIDs: a.SourceIDs, AgentID: a.AgentID,
			AgentName: map[string]string{"web": "Web Agent", "doc": "Doc Agent"}[a.AgentID], RequestedBy: "lin", Instruction: a.Instruction, Expected: a.Expected}
		d.tasks[t.ID] = t
		m = d.snapshot(t)
	case "decide":
		t := d.tasks[a.TaskID]
		if t == nil || t.Revision != a.Revision || !roomTaskWaiting(t) {
			return source.ChatAnswer[source.RoomMessage]{Error: "changed"}, nil
		}
		t.Revision++
		t.Resolution = &source.RoomTaskResolution{By: "lin", Decision: a.Decision, At: d.at}
		t.Question = nil
		switch a.Decision {
		case "accept":
			t.State = taskDone
		case "stop":
			t.State = taskCancelled
		default:
			t.State = taskRunning
		}
		m = d.snapshot(t)
	}
	d.seen[a.RequestID] = m
	return source.ChatAnswer[source.RoomMessage]{OK: true, Value: m}, nil
}

func (d *deskRoom) sent() []source.RoomAction {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]source.RoomAction(nil), d.actions...)
}

// The scenario's room: Lin and Lan's ideas, a task waiting on a question, another with two versions.
func deskScenario(d *deskRoom) {
	d.add("lin", "owner", "Friday: a sign-up page for the book club", map[string]any{"thought": true})
	d.add("lan", "guest", "Cap it at 20, then a waiting list", map[string]any{"thought": true, "replyTo": 1})
	d.add("lan", "guest", "Put the waiting-list rule under the button", map[string]any{"thought": true})
	ask := &source.RoomTask{ID: "task-a", Revision: 2, State: taskWaitingInput, SourceIDs: []int64{1, 2}, AgentID: "web", AgentName: "Web Agent",
		RequestedBy: "lin", Instruction: "Sign-up page for Friday's book club", Expected: "a sign-up page",
		Question: &source.RoomTaskQuestion{Text: "Should the waiting list also keep an email?", Options: []string{"Nickname only", "Nickname and email"}}}
	d.tasks[ask.ID] = ask
	first := *ask
	first.Revision, first.State, first.Question = 1, taskRunning, nil
	d.snapshot(&first)
	d.add("lin", "owner", "Nice, keep going", nil)
	d.snapshot(ask)
	page := &source.RoomTask{ID: "task-b", Revision: 3, State: taskWaitingReview, SourceIDs: []int64{1, 2, 3}, AgentID: "web", AgentName: "Web Agent",
		RequestedBy: "lin", Instruction: "Sign-up page", Expected: "a sign-up page",
		Versions: []source.RoomTaskVersion{
			{Number: 1, Text: "# Book club sign-up\nFriday 7 pm\n[Sign up]\nWaiting list opens at 20.", At: d.at},
			{Number: 2, Text: "# Book club sign-up\nFriday 7 pm\n[Sign up]\nFull at 20: later sign-ups join the waiting list (nickname only).", At: d.at + 1},
		}}
	d.tasks[page.ID] = page
	d.snapshot(page)
}

func deskRig(t *testing.T, collab bool) (*Store, *deskRoom, chan func()) {
	fx := loadFixture(t)
	room := newDeskRoom(fx)
	room.collab = collab
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: room, ctx: ctx, update: func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	}}
	return s, room, updates
}

func deskRead(t *testing.T, s *Store, updates chan func(), what string, done func(p7RoomState) bool) p7RoomState {
	t.Helper()
	var st p7RoomState
	p7Pump(t, updates, what, func() bool {
		s.p7RoomPass()
		_, st, _ = s.roomDeskRoom()
		return done(st)
	})
	return st
}

func TestRoomFeedOneEntryPerTask(t *testing.T) {
	d := newDeskRoom(Fixture{})
	deskScenario(d)
	var msgs []source.RoomMessage
	for _, raw := range d.msgs {
		m, ok := p7ParseRoomMessage(raw)
		if !ok {
			t.Fatalf("unparsed %v", raw)
		}
		msgs = append(msgs, m)
	}
	feed := roomFeed(msgs)
	var order []string
	for _, e := range feed {
		if e.Task != nil {
			order = append(order, e.Task.ID+"@"+strconv.Itoa(e.Task.Revision)+"#"+strconv.FormatInt(e.Msg.ID, 10))
		} else {
			order = append(order, e.Msg.Text[:3])
		}
	}
	// task-a stands where it first arrived (message 4) with its latest snapshot (revision 2).
	if got := strings.Join(order, " "); got != "Fri Cap Put task-a@2#4 Nic task-b@3#7" {
		t.Fatalf("feed %s", got)
	}
	f := roomDeskFactsOf(source.ChatRoomNow{}, msgs)
	if len(f.Artifacts) != 1 || len(f.Waiting) != 2 || len(f.TasksFrom[1]) != 2 || f.TaskAt["task-a"] != 4 {
		t.Fatalf("facts: artifacts %d waiting %d from(1) %v at %d", len(f.Artifacts), len(f.Waiting), f.TasksFrom[1], f.TaskAt["task-a"])
	}
	if !msgs[0].Thought || msgs[1].ReplyTo != 1 || msgs[3].Task == nil {
		t.Fatalf("extras not read: %+v", msgs[:4])
	}
}

func TestRoomParseDropsBadTask(t *testing.T) {
	m, ok := p7ParseRoomMessage(map[string]any{"id": 5.0, "at": 1.0, "author": map[string]any{"username": "a", "role": "agent"}, "text": "x",
		"task": map[string]any{"id": "t", "state": "exploded"}, "replyTo": -3.0})
	if !ok || m.Task != nil || m.ReplyTo != 0 {
		t.Fatalf("bad task kept: %+v %v", m, ok)
	}
	m, ok = p7ParseRoomMessage(map[string]any{"id": 6.0, "at": 1.0, "author": map[string]any{"username": "a", "role": "agent"}, "text": "",
		"task": map[string]any{"id": "t", "state": "done", "revision": "two"}})
	if !ok || m.Task != nil {
		t.Fatalf("an undecodable task must drop alone: %+v %v", m, ok)
	}
}

func TestRoomDiff(t *testing.T) {
	got := roomDiff("a\nb\nc", "a\nB\nc\nd")
	var b strings.Builder
	for _, l := range got {
		b.WriteString(map[int]string{-1: "-", 0: "=", 1: "+"}[l.Op] + l.Text + " ")
	}
	if b.String() != "=a -b +B =c +d " {
		t.Fatalf("diff %q", b.String())
	}
}

// Enter records a line and starts nothing; a hand-off sends the chosen lines once
// under one request id, kept through a refusal; a decision names the revision it
// saw, a second press while it is on its way sends nothing, and a decision someone
// else already made is said and read again.
func TestRoomDeskActions(t *testing.T) {
	s, room, updates := deskRig(t, true)
	deskScenario(room)
	key := roomKeyOf("")
	deskRead(t, s, updates, "the room", func(st p7RoomState) bool { return st.Kind == "ready" && len(st.Messages) == 7 })
	d := &s.rdesk

	d.draft = "Snacks?"
	s.roomDeskRecord(key)
	p7Pump(t, updates, "the line", func() bool { return d.draft == "" })
	if a := room.sent(); len(a) != 1 || a[0].Kind != "record" || a[0].Text != "Snacks?" || a[0].RequestID == "" {
		t.Fatalf("record: %+v", a)
	}

	_, st, _ := s.roomDeskRoom()
	f := roomDeskFactsOf(st.Room, st.Messages)
	d.toggle(1)
	s.roomDeskOpenSend(st.Room, f, 2)
	if d.send == nil || len(d.send.sources) != 2 || d.send.agentID != "web" {
		t.Fatalf("preview: %+v", d.send)
	}
	d.send.instruction = "Sign-up page"
	room.mu.Lock()
	room.fail = []string{"busy"}
	room.mu.Unlock()
	s.roomDeskStart(key, f.Agents)
	s.roomDeskStart(key, f.Agents) // a second press on the way does nothing
	p7Pump(t, updates, "the refusal", func() bool { return d.send != nil && d.send.pending.err != "" })
	first := room.sent()[1].RequestID
	if len(room.sent()) != 2 || len(d.selected) != 2 {
		t.Fatalf("refused hand-off: %d sent, %d chosen", len(room.sent()), len(d.selected))
	}
	s.roomDeskStart(key, f.Agents)
	p7Pump(t, updates, "the hand-off", func() bool { return d.send == nil })
	a := room.sent()[2]
	if a.Kind != "start" || a.RequestID != first || len(a.SourceIDs) != 2 || a.AgentID != "web" || a.Instruction != "Sign-up page" {
		t.Fatalf("start: %+v (first id %s)", a, first)
	}
	if len(d.selected) != 0 || d.handed != "Web Agent" {
		t.Fatalf("after: chosen %v handed %q", d.selected, d.handed)
	}

	task := f.Tasks["task-a"]
	s.roomDeskDecide(key, task, "answer", "Nickname only")
	s.roomDeskDecide(key, task, "answer", "Nickname only")
	p7Pump(t, updates, "the answer", func() bool { return d.decide["task-a"] == nil })
	n := len(room.sent())
	if a := room.sent()[n-1]; n != 4 || a.Kind != "decide" || a.TaskID != "task-a" || a.Revision != 2 || a.Decision != "answer" || a.Text != "Nickname only" {
		t.Fatalf("decide: %d sent, %+v", n, room.sent()[n-1])
	}
	// The same press again, on the revision it saw: someone else (this one) already answered.
	s.roomDeskDecide(key, task, "accept", "")
	p7Pump(t, updates, "the conflict", func() bool { return d.said == "changed" })
	if d.decide["task-a"] != nil {
		t.Fatal("a conflicted decision is kept")
	}
}

// An action that found the room offline goes again by itself, as the same request.
func TestRoomDeskOfflineRetry(t *testing.T) {
	s, room, updates := deskRig(t, true)
	deskScenario(room)
	key := roomKeyOf("")
	deskRead(t, s, updates, "the room", func(st p7RoomState) bool { return st.Kind == "ready" })
	room.fail = []string{"offline"}
	s.rdesk.draft = "Coffee after?"
	s.roomDeskRecord(key)
	p7Pump(t, updates, "offline", func() bool { return s.rdesk.record != nil && s.rdesk.record.err == "offline" })
	if s.rdesk.draft != "Coffee after?" {
		t.Fatalf("draft lost: %q", s.rdesk.draft)
	}
	s.rdesk.record.at = time.Now().Add(-roomDeskRetryEvery)
	_, st, _ := s.roomDeskRoom()
	s.roomDeskRetry(key, st)
	p7Pump(t, updates, "the retry", func() bool { return s.rdesk.record == nil })
	if a := room.sent(); len(a) != 2 || a[0].RequestID != a[1].RequestID || s.rdesk.draft != "" {
		t.Fatalf("retry: %+v, draft %q", a, s.rdesk.draft)
	}
}

// A member of a room whose owner keeps the agents to themself sees no way to act.
func TestRoomDeskMemberWithoutCollab(t *testing.T) {
	s := &Store{member: &roomMember{owner: "lin"}}
	room := source.ChatRoomNow{Role: "owner", Owner: "lin"}
	if s.roomDeskMayAct(room) {
		t.Fatal("a member acts without collaboration")
	}
	room.Collab = true
	if !s.roomDeskMayAct(room) {
		t.Fatal("collaboration on: members act")
	}
	if (&Store{}).roomDeskMayAct(source.ChatRoomNow{Role: "owner"}) == false {
		t.Fatal("the owner acts")
	}
}

// The desk drawn: the capsule's counts, the review apart, a waiting task's
// options in the thread, and the views. COOKREW_SHOT_DIR=<dir> keeps the frames.
func TestRoomDeskDrawn(t *testing.T) {
	for _, size := range []struct {
		name string
		w, h int
	}{{"desk", 1280, 820}, {"phone", 390, 844}} {
		t.Run(size.name, func(t *testing.T) {
			s, room, updates := deskRig(t, true)
			deskScenario(room)
			view := ui.NewTester(s.View, size.w, size.h)
			view.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
			pump := func(what string, done func() bool) {
				p7Pump(t, updates, what, func() bool { view.Frame(); return done() })
			}
			pump("the desk", func() bool { return view.HasText("Waiting for you 2") })
			for _, want := range []string{"Artifacts", "Agents", "Should the waiting list also keep an email?", "Nickname only", "What’s on your mind? Jot it down first"} {
				if !view.HasText(want) {
					t.Fatalf("missing %q in %v", want, view.Texts())
				}
			}
			shot := func(name string) {
				if dir := os.Getenv("COOKREW_SHOT_DIR"); dir != "" {
					p6RoomShot(t, filepath.Join(dir, "room-desk-"+size.name+"-"+name+".png"), view.Image())
				}
			}
			shot("chat")
			// Choose two ideas and open the preview.
			s.rdesk.toggle(1)
			s.rdesk.toggle(2)
			view.Frame()
			if err := view.Click("✦ Hand to Agent"); err != nil {
				t.Fatal(err)
			}
			view.Frame()
			if !view.HasText("✦ Start making") {
				t.Fatalf("no preview: %v", view.Texts())
			}
			shot("handoff")
			s.rdesk.send = nil
			s.rdesk.selected = nil
			s.roomDeskOpenTab(deskArtifacts)
			s.rdesk.pick = "task-b"
			s.rdesk.version = map[string]int{"task-b": 2}
			s.rdesk.compare = map[string]bool{"task-b": true}
			view.Frame()
			if !view.HasText("☑ Compare with v1") {
				t.Fatalf("no artifact: %v", view.Texts())
			}
			shot("artifact")
			s.roomDeskOpenTab(deskReview)
			view.Frame()
			shot("review")
			s.roomDeskOpenTab(deskAgents)
			view.Frame()
			shot("agents")
			s.rdesk.open = false
			view.Frame()
			if !view.HasText("Room") {
				t.Fatalf("closed desk has no way back: %v", view.Texts())
			}
			shot("closed")
		})
	}
}

// The desk speaks English on every device for now (the Chinese wording is not settled),
// a Chinese one included.
func TestRoomDeskEnglishOnAChineseDevice(t *testing.T) {
	s, room, updates := deskRig(t, true)
	deskScenario(room)
	view := ui.NewTester(s.View, 390, 844)
	view.SetLocale("zh-CN")
	view.SetPreferences(ui.Preferences{ReduceMotion: true, TextScale: 1})
	p7Pump(t, updates, "the desk", func() bool { view.Frame(); return view.HasText("Waiting for you 2") })
	for _, want := range []string{"What’s on your mind? Jot it down first", "Hand to Agent", "Artifacts 1", "Agents 2", "Web Agent asks", "Accept", "Request changes", "Not now"} {
		if !view.HasText(want) {
			t.Fatalf("missing %q in %v", want, view.Texts())
		}
	}
	for _, text := range view.Texts() {
		for _, r := range text {
			if r >= 0x4E00 && r <= 0x9FFF {
				t.Fatalf("Chinese on the desk: %q", text)
			}
		}
	}
}

var _ = http.MethodGet
