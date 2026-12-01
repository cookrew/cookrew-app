package app

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/remote-hitl.ts and zoom/BarRemote.tsx: what needs you on the
// account's OTHER machines, in the bar's same two groups. Its agents are the
// machines' own fleet reads (waiting, or a reply nobody has seen); its
// artifacts are each machine's activity log, read at the one address that
// machine's allow-list takes and folded as this machine folds its own. Faces
// wear their workspace's mark and their machine's; their cards are read-only.

// The one read of another machine's log (shared/remote-machine-calls.ts · HITL_EVENTS_ROUTE).
const (
	m17RemoteEventsRoute = "api/events/query?types=note.created,note.updated,browser.created,browser.navigated,note.deleted,browser.closed,workspace.deleted&limit=300"
	m17RemoteRowsMax     = 1000
	m17RemoteEvery       = 15 * time.Second
)

type m17RemotePlace struct {
	MachineID     string
	MachineName   string
	MachineOS     *string
	WorkspaceID   string
	WorkspaceName string
	WorkspaceIcon *string
}

type m17RemoteAgent struct {
	m17RemotePlace
	AgentID string
	Name    string
	Harness string
	Orch    bool
	Why     string // waiting | reply
	At      float64
	Line    *string
}

type m17RemoteItem struct {
	m17RemotePlace
	ID    string
	Kind  string
	Title string
	At    float64
}

// m17RemoteLog is one machine's log as read, and this browser's book of what
// it has looked at there.
type m17RemoteLog struct {
	// mu guards the log: its read runs off the UI thread, and a read that
	// changed nothing wakes nobody (the frame would only be redrawn as it was).
	mu     sync.Mutex
	art    m17Artifacts
	book   map[string]float64
	cutoff *float64
	at     time.Time
	busy   bool
	gen    uint64
}

// m17RemoteAgents is remote-hitl.ts · remoteAgentsOf: the other machines'
// agents that want you, in their own fleet reads.
func (s *Store) m17RemoteAgents() []m17RemoteAgent {
	var out []m17RemoteAgent
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.Snapshot == nil {
			continue
		}
		for _, ws := range m.Snapshot.Workspaces {
			if ws.Served {
				continue
			}
			os := wsOS(m.OS)
			for _, a := range ws.Agents {
				if a.Phase != "waiting" && a.Phase != "replied" {
					continue
				}
				e := m17RemoteAgent{
					m17RemotePlace: m17RemotePlace{MachineID: m.ID, MachineName: m.nameOf(), MachineOS: os, WorkspaceID: ws.ID, WorkspaceName: ws.Name, WorkspaceIcon: ws.Icon},
					AgentID:        a.ID, Name: a.Name, Harness: a.Harness, Orch: a.Orch,
					Why: map[bool]string{true: "waiting", false: "reply"}[a.Phase == "waiting"],
					At:  m.Snapshot.At, Line: a.Reply,
				}
				if a.PhaseSince != nil {
					e.At = *a.PhaseSince
				}
				if e.Line == nil {
					e.Line = a.Task
				}
				out = append(out, e)
			}
		}
	}
	return out
}

// m17OneOrder is remote-hitl.ts · oneOrder: waiting first, then newest.
func m17OneOrder[T interface {
	m17Rank() int
	m17At() float64
}](list []T) []T {
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].m17Rank() != list[j].m17Rank() {
			return list[i].m17Rank() < list[j].m17Rank()
		}
		return list[i].m17At() > list[j].m17At()
	})
	return list
}

func (e m17RemoteAgent) m17Rank() int {
	if e.Why == "waiting" {
		return 0
	}
	return 1
}
func (e m17RemoteAgent) m17At() float64 { return e.At }

func (e m17RemoteItem) m17Rank() int {
	// A change is news: behind a waiting agent, level with a reply.
	return 1
}
func (e m17RemoteItem) m17At() float64 { return e.At }

// m17RemoteItems is remote-hitl.ts · remoteItemsOf: what agents changed on the
// other machines since you looked there, newest first.
func (s *Store) m17RemoteItems() []m17RemoteItem {
	var out []m17RemoteItem
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.Snapshot == nil || s.m17.remoteLogs == nil {
			continue
		}
		log, ok := s.m17.remoteLogs[m.ID]
		if !ok {
			continue
		}
		log.mu.Lock()
		cutoff, book := log.cutoff, make(map[string]float64, len(log.book))
		for id, at := range log.book {
			book[id] = at
		}
		all := make([]m17Artifact, 0, len(log.art.entries))
		for _, e := range log.art.entries {
			all = append(all, e)
		}
		log.mu.Unlock()
		if cutoff == nil {
			continue
		}
		os := wsOS(m.OS)
		names := map[string]bool{}
		byID := map[string]FleetWorkspace{}
		for _, ws := range m.Snapshot.Workspaces {
			names[ws.ID] = !ws.Served
			byID[ws.ID] = ws
		}
		for _, e := range m17InboxOf(all, book, cutoff, names, "") {
			ws, ok := byID[e.WorkspaceID]
			if !ok {
				continue
			}
			out = append(out, m17RemoteItem{
				m17RemotePlace: m17RemotePlace{MachineID: m.ID, MachineName: m.nameOf(), MachineOS: os, WorkspaceID: ws.ID, WorkspaceName: ws.Name, WorkspaceIcon: ws.Icon},
				ID:             e.ID, Kind: e.Kind, Title: e.Title, At: e.At,
			})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

// m17RemoteRead reads one machine's log (the bar's own clock: every m17RemoteEvery,
// while the bar is on show; remote-hitl.ts · HITL_REMOTE_MS).
func (s *Store) m17RemoteRead(machineID string) {
	calls, ok := s.m17Calls()
	if !ok {
		return
	}
	if s.m17.remoteLogs == nil {
		s.m17.remoteLogs = map[string]*m17RemoteLog{}
	}
	log := s.m17.remoteLogs[machineID]
	if log == nil {
		log = &m17RemoteLog{book: map[string]float64{}, art: m17Artifacts{}}
		s.m17.remoteLogs[machineID] = log
	}
	log.mu.Lock()
	busy, at := log.busy, log.at
	log.mu.Unlock()
	if busy || (!at.IsZero() && time.Since(at) < m17RemoteEvery) {
		return
	}
	log.mu.Lock()
	log.busy = true
	log.gen++
	gen := log.gen
	log.mu.Unlock()
	s.wakeAfter(m17RemoteEvery)
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		a := calls.CallMachine(ctx, machineID, "GET", m17RemoteEventsRoute, nil)
		var events []m17LogEvent
		if a.Status == 200 && len(a.Body) > 0 {
			var body struct {
				Events []json.RawMessage `json:"events"`
			}
			if json.Unmarshal(a.Body, &body) == nil {
				rows := body.Events
				if len(rows) > m17RemoteRowsMax {
					rows = rows[len(rows)-m17RemoteRowsMax:]
				}
				for _, raw := range rows {
					if e, ok := m17AsLogEvent(raw); ok {
						events = append(events, e)
					}
				}
			}
		}
		q := s.m17.remoteLogs[machineID]
		if q == nil {
			return
		}
		q.mu.Lock()
		if q.gen != gen {
			q.mu.Unlock()
			return
		}
		q.busy, q.at = false, time.Now()
		if len(events) == 0 {
			q.mu.Unlock()
			return // nothing new: no frame to redraw
		}
		newest := 0.0
		for _, e := range events {
			newest = maxFloat(newest, e.Timestamp)
		}
		// The first read starts the book: what was there before is not news.
		if q.cutoff == nil {
			at := newest
			q.cutoff = &at
		}
		before := len(q.art.entries)
		m17FoldInto(&q.art, events)
		changed := len(q.art.entries) != before
		q.mu.Unlock()
		if !changed {
			return
		}
		s.update(func() {})
	}()
}

// m17RemotePump asks every other machine that is read, while the bar is up.
func (s *Store) m17RemotePump() {
	if !s.m17BarVisible() {
		return
	}
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.Snapshot == nil {
			continue
		}
		s.m17RemoteRead(m.ID)
	}
}

// m17RemoteSeen marks one artifact of another machine as looked at.
func (s *Store) m17RemoteSeen(machineID, id string, at float64) {
	if s.m17.remoteLogs == nil {
		return
	}
	log := s.m17.remoteLogs[machineID]
	if log == nil {
		return
	}
	log.mu.Lock()
	defer log.mu.Unlock()
	if held, ok := log.book[id]; ok && held >= at {
		return
	}
	log.book[id] = at
}

// wsOS is a machine's os as a place names it (nil for none).
func wsOS(os string) *string {
	if os == "" {
		return nil
	}
	return &os
}

func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}

// m17RemoteFaceKey is a face's key: `remote:<machine>:<id>` (remote-hitl.ts · remoteKey).
func m17RemoteFaceKey(machineID, id string) string { return "remote:" + machineID + ":" + id }

// m17RemoteAgentLabel and m17RemoteItemLabel are remote-hitl.ts' two labels.
func m17RemoteAgentLabel(e m17RemoteAgent) string {
	why := "replied"
	if e.Why == "waiting" {
		why = "needs you"
	}
	return e.Name + ", " + why + ", in " + e.WorkspaceName + ", on " + e.MachineName
}

func m17RemoteItemLabel(e m17RemoteItem) string {
	kind := "Note"
	if e.Kind == "browser" {
		kind = "Browser"
	}
	return kind + ": " + e.Title + ", in " + e.WorkspaceName + ", on " + e.MachineName + ", new"
}

// m17RemoteFace draws one of the other machines' faces in the bar's groups: its
// avatar (an agent's) or its page's tint (an item's), and its two marks — the
// workspace's badge and the machine's first letter (BarRemote.tsx · Marks).
func (s *Store) m17RemoteFace(c *ui.Context, k Ink, key, label string, body func()) ui.Element {
	el := ui.Box(c).Size(24, 24).Radius(12).Background(k.Paper).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Key(key).Label(label)
	return el.Children(func() {
		body()
	})
}

// m17RemoteMarks is the badge and the machine's letter on a face's corner.
func m17RemoteMarks(c *ui.Context, k Ink, icon *string, workspace, machine string) {
	badge := ""
	if icon != nil && jsTrim(*icon) != "" {
		badge = *icon
	} else {
		badge = m17BadgeOf(map[string]any{"name": workspace})
	}
	ui.Text(c, badge).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card).Size(10, 10).
		TextAlign(ui.Center).LineHeight(1.5).Radius(2).Background(k.SealFill).Absolute().Left(-3).Top(-3).IgnoreInput(true)
	ui.Text(c, m17MachineMark(machine)).Font(Mono).FontSize(7).FontWeight(700).TextColor(k.Card).Size(10, 10).
		TextAlign(ui.Center).LineHeight(1.5).Radius(5).Background(k.Ink).Absolute().Right(-3).Bottom(-3).IgnoreInput(true)
}

// m17BarRemoteCard is BarAwayCard with a machine: who or what it is, where, and
// why it is here — read-only, "in <workspace> · on <machine>", its Open going
// into that machine (BarRemote.tsx · RemoteAgentCard / RemoteItemCard).
func (s *Store) m17BarRemoteCard(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64) {
	title, where, machine, line, since := "", "", "", "", ""
	var faceEl func()
	if b.Kind == "agent" {
		for _, e := range s.m17RemoteAgents() {
			if m17RemoteFaceKey(e.MachineID, e.AgentID) != b.ID {
				continue
			}
			title, where, machine = e.Name, e.WorkspaceName, e.MachineName
			word := "replied"
			if e.Why == "waiting" {
				word = "needs you"
			}
			line = word
			if e.Line != nil && jsTrim(*e.Line) != "" {
				line = word + " · " + firstLine(*e.Line)
			}
			agent := e
			faceEl = func() {
				Avatar(c, FaceOf(agent.AgentID, agent.Harness, map[bool]string{true: "waiting", false: "done"}[agent.Why == "waiting"], agent.Orch, "small"), 40)
			}
		}
	} else {
		for _, e := range s.m17RemoteItems() {
			if m17RemoteFaceKey(e.MachineID, e.ID) != b.ID {
				continue
			}
			title, where, machine = e.Title, e.WorkspaceName, e.MachineName
			kind := "Note"
			if e.Kind == "browser" {
				kind = "Browser"
			}
			line = kind + " an agent changed"
			at := e.At
			since = m17Since(&at, float64(time.Now().UnixMilli()))
			item := e
			faceEl = func() {
				ui.Box(c).Size(30, 30).Radius(6).Background(tintOf(item.ID))
			}
		}
	}
	if title == "" {
		s.m17.bar = nil
		return
	}
	cw := cardW * cardS * 0.92
	x, y := m17BarSpot(face, cw, 160, w, s.m17BarFloor(h, w), 0)
	At(ui.Column(c).Width(float32(cw)).ZIndex(55).Padding(16*cardS, 16*cardS).Gap(6*cardS).
		Background(k.Card).Radius(14*cardS).Border(1, k.Hair2).Shadow(0, 14, 36, 0, k.Shadow).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(40, 40).Radius(20).Background(k.Paper).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(faceEl)
			ui.Column(c).Grow(1).MinWidth(0).Children(func() {
				ui.Text(c, title).Font(Serif).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine()
				ui.Text(c, "in "+where+" · on "+machine).Font(Mono).FontSize(10.5).TextColor(k.Muted).SingleLine()
			})
			ui.Text(c, "×").Font(Mono).FontSize(15).TextColor(k.Ink).Key("bar-remote-x").Label("Close " + title + "'s card").OnClick(s.m17BarClose)
		})
		ui.Text(c, line).Font(Mono).FontSize(11.5).LineHeight(1.39).TextColor(k.InkSoft).Wrap().MaxLines(3)
		if since != "" {
			ui.Text(c, since).Font(Mono).FontSize(10).TextColor(k.Muted)
		}
		button := "Open in " + where
		if machine != "" {
			button = "Open on " + machine
		}
		petCardButton(c, k, button, 0).Label(button).OnClick(func() {
			s.m17BarClose()
			if s.OpenMachine != nil {
				s.OpenMachine(machineIDOf(b.ID))
			}
		})
	}), x, y).Key("bar-remote-" + b.ID).Label(title + ", in " + where + ", on " + machine)
}

// machineIDOf reads the machine out of a remote face's key (`remote:<machine>:<id>`).
func machineIDOf(key string) string {
	rest := strings.TrimPrefix(key, "remote:")
	if at := strings.IndexByte(rest, ':'); at >= 0 {
		return rest[:at]
	}
	return ""
}
