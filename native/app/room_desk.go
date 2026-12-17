package app

import (
	"crypto/rand"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE ROOM DESK: a sandbox room as the team's everyday workspace (gulpill).
// People jot ideas in the room; chosen ideas are handed to an agent as a task;
// the task's card updates in place, asks a person when it needs one, and its
// versions are the room's artifacts.
//
// It stands in whichever Store runs on the room's own page (a source.RoomPage):
// the owner's sandbox entered as a machine (p6_machine_guest.go), a member's app
// on the desktop (p6_room_app.go) and on the console (console_room.go). So the
// owner and every member reach it the same way, with the workspace's crew and
// canvas still under it. The room itself is P7's store (roomLook); what is said
// goes through source.RoomWriter (room_desk_do.go); this file is the desk's
// state and its pure rules, room_desk_view.go and room_desk_task.go draw it.

// Desk tabs: the conversation, and the capsule's three views beside it.
const (
	deskChat      = "chat"
	deskArtifacts = "artifacts"
	deskAgents    = "agents"
	deskReview    = "review"
)

// Task states as the room stream says them.
const (
	taskQueued        = "queued"
	taskRunning       = "running"
	taskWaitingInput  = "waiting_input"
	taskWaitingReview = "waiting_review"
	taskDone          = "done"
	taskFailed        = "failed"
	taskCancelled     = "cancelled"
)

var roomTaskStates = map[string]bool{taskQueued: true, taskRunning: true, taskWaitingInput: true, taskWaitingReview: true,
	taskDone: true, taskFailed: true, taskCancelled: true}

// roomTaskValid is a task snapshot the desk can show: an id and a known state.
func roomTaskValid(t *source.RoomTask) bool {
	return t != nil && t.ID != "" && len(t.ID) <= 128 && roomTaskStates[t.State]
}

// roomTaskWaiting is a task paused on a person.
func roomTaskWaiting(t *source.RoomTask) bool {
	return t != nil && (t.State == taskWaitingInput || t.State == taskWaitingReview)
}

// roomDeskUI is the desk as this Store holds it: kept across tab switches, so the
// draft, the chosen lines and each view's scroll survive a look elsewhere.
type roomDeskUI struct {
	open     bool
	opened   bool // opened once by itself, when its room was first read
	tab      string
	draft    string
	replyTo  int64
	selected []int64 // in the order chosen
	scroll   map[string]*ui.ScrollState
	// jump is a line to bring into view (and mark) on the next frame; mark keeps it marked a moment.
	jump    int64
	mark    int64
	markAt  time.Time
	pick    string // the artifact (task id) open in the Artifacts view
	version map[string]int
	compare map[string]bool
	// typed is a task's answer or change request being written; decide its pending decision.
	typed  map[string]*string
	revise map[string]bool // a task whose change request is being written
	decide map[string]*roomPending
	// follow is how many lines the conversation held when last drawn (to keep its foot in view).
	follow int
	record *roomPending
	send   *roomDispatch
	// handed is the last hand-off, for its 250 ms flight into the capsule and its line.
	handed   string
	handedN  int
	handedAt time.Time
	// handedSaid: the hand-off's line was told to a screen reader.
	handedSaid bool
	said       string // the desk's own line (a refusal, a reload)
	// agents is the room's agents as last drawn (a retry names who it hands to).
	agents []source.RoomWorkAgent
}

// roomPending is one action on its way, kept whole for a retry under the same request id.
type roomPending struct {
	action source.RoomAction
	busy   bool
	err    string
	at     time.Time
}

// roomDispatch is the hand-off preview: what goes to which agent, before it goes.
type roomDispatch struct {
	pending     roomPending
	sources     []int64
	agentID     string
	instruction string
	expected    string
}

func (d *roomDeskUI) scrollOf(tab string) *ui.ScrollState {
	if d.scroll == nil {
		d.scroll = map[string]*ui.ScrollState{}
	}
	if d.scroll[tab] == nil {
		d.scroll[tab] = &ui.ScrollState{}
	}
	return d.scroll[tab]
}

func (d *roomDeskUI) typedOf(id string) *string {
	if d.typed == nil {
		d.typed = map[string]*string{}
	}
	if d.typed[id] == nil {
		d.typed[id] = new(string)
	}
	return d.typed[id]
}

func (d *roomDeskUI) isSelected(id int64) bool {
	for _, one := range d.selected {
		if one == id {
			return true
		}
	}
	return false
}

// toggle chooses a line, or lets it go.
func (d *roomDeskUI) toggle(id int64) {
	out := make([]int64, 0, len(d.selected)+1)
	found := false
	for _, one := range d.selected {
		if one == id {
			found = true
			continue
		}
		out = append(out, one)
	}
	if !found {
		out = append(out, id)
	}
	d.selected = out
}

// newRequestID is a v4 UUID: one per action, kept for its retry so the room takes it once.
func newRequestID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// roomFeedEntry is one entry of the desk's conversation: a line, or a task at
// the place its first snapshot arrived, shown as its latest.
type roomFeedEntry struct {
	Msg  source.RoomMessage
	Task *source.RoomTask
}

// roomTasksOf is each task's latest snapshot by id (the highest revision, then
// the later message), and the ids in the order they first arrived.
func roomTasksOf(msgs []source.RoomMessage) (map[string]*source.RoomTask, []string) {
	latest := map[string]*source.RoomTask{}
	at := map[string]int64{}
	var order []string
	for _, m := range msgs {
		t := m.Task
		if !roomTaskValid(t) {
			continue
		}
		old, seen := latest[t.ID]
		if !seen {
			order = append(order, t.ID)
		}
		if !seen || t.Revision > old.Revision || (t.Revision == old.Revision && m.ID > at[t.ID]) {
			latest[t.ID], at[t.ID] = t, m.ID
		}
	}
	return latest, order
}

// roomFeed is the conversation: every line once, each task once at its first place.
func roomFeed(msgs []source.RoomMessage) []roomFeedEntry {
	latest, _ := roomTasksOf(msgs)
	shown := map[string]bool{}
	out := make([]roomFeedEntry, 0, len(msgs))
	for _, m := range msgs {
		if t := m.Task; roomTaskValid(t) {
			if shown[t.ID] {
				continue
			}
			shown[t.ID] = true
			out = append(out, roomFeedEntry{Msg: m, Task: latest[t.ID]})
			continue
		}
		if m.Task != nil {
			continue // a snapshot the desk cannot read is not a line either
		}
		out = append(out, roomFeedEntry{Msg: m})
	}
	return out
}

// roomDeskFacts is what the capsule and the views count, read once a frame.
type roomDeskFacts struct {
	Feed      []roomFeedEntry
	Tasks     map[string]*source.RoomTask
	Order     []string // tasks, first arrived first
	Artifacts []*source.RoomTask
	Waiting   []*source.RoomTask
	Agents    []source.RoomWorkAgent
	ByID      map[int64]source.RoomMessage
	// TasksFrom is, for a line, the tasks made from it (its back-links); TaskAt a task's place in the conversation.
	TasksFrom map[int64][]string
	TaskAt    map[string]int64
}

func roomDeskFactsOf(room source.ChatRoomNow, msgs []source.RoomMessage) roomDeskFacts {
	f := roomDeskFacts{Feed: roomFeed(msgs), ByID: make(map[int64]source.RoomMessage, len(msgs)), TasksFrom: map[int64][]string{}, TaskAt: map[string]int64{}}
	f.Tasks, f.Order = roomTasksOf(msgs)
	for _, m := range msgs {
		f.ByID[m.ID] = m
	}
	for _, e := range f.Feed {
		if e.Task != nil {
			f.TaskAt[e.Task.ID] = e.Msg.ID
		}
	}
	for _, id := range f.Order {
		t := f.Tasks[id]
		if len(t.Versions) > 0 {
			f.Artifacts = append(f.Artifacts, t)
		}
		if roomTaskWaiting(t) {
			f.Waiting = append(f.Waiting, t)
		}
		for _, src := range t.SourceIDs {
			f.TasksFrom[src] = append(f.TasksFrom[src], id)
		}
	}
	f.Agents = roomDeskAgents(room, f)
	return f
}

// roomDeskAgents is who works in this room: the room's own list, else every
// agent a task names, else the room's agent.
func roomDeskAgents(room source.ChatRoomNow, f roomDeskFacts) []source.RoomWorkAgent {
	if len(room.WorkAgents) > 0 {
		return room.WorkAgents
	}
	seen := map[string]bool{}
	var out []source.RoomWorkAgent
	for _, id := range f.Order {
		t := f.Tasks[id]
		key := shownOr(t.AgentID, t.AgentName)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, source.RoomWorkAgent{ID: t.AgentID, Name: shownOr(t.AgentName, t.AgentID)})
	}
	if len(out) == 0 && room.AgentName != "" {
		out = append(out, source.RoomWorkAgent{Name: room.AgentName})
	}
	return out
}

// roomSelectable is a line a person can choose for a task: people's words, not the agent's, not a task.
func roomSelectable(m source.RoomMessage) bool {
	return m.Author.Role != "agent" && m.Task == nil && strings.TrimSpace(m.Text) != ""
}

// roomLatestVersion is a task's newest version, nil before its first.
func roomLatestVersion(t *source.RoomTask) *source.RoomTaskVersion {
	if t == nil || len(t.Versions) == 0 {
		return nil
	}
	best := &t.Versions[0]
	for i := range t.Versions {
		if t.Versions[i].Number > best.Number {
			best = &t.Versions[i]
		}
	}
	return best
}

// roomVersion is a task's version n, else its newest.
func roomVersion(t *source.RoomTask, n int) *source.RoomTaskVersion {
	for i := range t.Versions {
		if t.Versions[i].Number == n {
			return &t.Versions[i]
		}
	}
	return roomLatestVersion(t)
}

// roomVersionsSorted is a task's versions, oldest first.
func roomVersionsSorted(t *source.RoomTask) []source.RoomTaskVersion {
	out := append([]source.RoomTaskVersion(nil), t.Versions...)
	sort.Slice(out, func(i, j int) bool { return out[i].Number < out[j].Number })
	return out
}

// roomDiffLine is one line of a comparison: kept (0), taken out (-1) or put in (+1).
type roomDiffLine struct {
	Op   int
	Text string
}

// roomDiff compares two versions line by line (a longest common run; long texts
// are compared on their first 400 lines each, as a reader can follow).
func roomDiff(before, after string) []roomDiffLine {
	a, b := strings.Split(before, "\n"), strings.Split(after, "\n")
	if len(a) > 400 {
		a = a[:400]
	}
	if len(b) > 400 {
		b = b[:400]
	}
	n, m := len(a), len(b)
	lcs := make([][]int, n+1)
	for i := range lcs {
		lcs[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if a[i] == b[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else {
				lcs[i][j] = max(lcs[i+1][j], lcs[i][j+1])
			}
		}
	}
	var out []roomDiffLine
	i, j := 0, 0
	for i < n && j < m {
		switch {
		case a[i] == b[j]:
			out = append(out, roomDiffLine{0, a[i]})
			i, j = i+1, j+1
		case lcs[i+1][j] >= lcs[i][j+1]:
			out = append(out, roomDiffLine{-1, a[i]})
			i++
		default:
			out = append(out, roomDiffLine{1, b[j]})
			j++
		}
	}
	for ; i < n; i++ {
		out = append(out, roomDiffLine{-1, a[i]})
	}
	for ; j < m; j++ {
		out = append(out, roomDiffLine{1, b[j]})
	}
	return out
}

// roomDeskRole is this Store's place in its room: a member's app is a member's,
// whatever the page's own read assumes (it reads as the page's owner).
func (s *Store) roomDeskRole(room source.ChatRoomNow) string {
	if s.member != nil {
		return "member"
	}
	return shownOr(room.Role, "owner")
}

// roomDeskMayAct is whether this person may hand work to agents and decide for
// them: the owner, or every member once the owner turned collaboration on. The
// room checks again; this only keeps a press that would be refused from looking open.
func (s *Store) roomDeskMayAct(room source.ChatRoomNow) bool {
	return s.roomDeskRole(room) == "owner" || room.Collab
}

// roomDeskRoom is this Store's room, when it stands on a room's page; ok false otherwise.
func (s *Store) roomDeskRoom() (string, p7RoomState, bool) {
	if _, page := s.src.(source.RoomPage); !page || s.shell.demo {
		return "", p7RoomState{}, false
	}
	key := roomKeyOf("")
	return key, s.roomLook(key, ""), true
}

// roomDeskTime is a line's time as the desk says it: the clock today, else the day too.
func roomDeskTime(at float64, now time.Time) string {
	if at <= 0 {
		return ""
	}
	t := time.UnixMilli(int64(at)).Local()
	if y, m, d := t.Date(); y == now.Year() && m == now.Month() && d == now.Day() {
		return t.Format("15:04")
	}
	return t.Format("Jan 2 15:04")
}
