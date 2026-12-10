package app

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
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
	// m17RemoteBookRoute is its HITL book folded there ({cutoff, rows}, allow-listed GET):
	// the owner's marks are not in the log read.
	m17RemoteBookRoute = "api/hitl/book"
	// m17RemoteMarksRoute is where the owner's marks go on that machine (allow-listed POST),
	// and m17RemoteCutoffRoute its starting point ({cutoff}, allow-listed GET).
	m17RemoteMarksRoute  = "api/hitl/marks"
	m17RemoteCutoffRoute = "api/hitl/cutoff"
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
	// Since is its phaseSince on that machine's clock (nil: unknown; never held, no buttons).
	Since *float64
	Line  *string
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
	mu  sync.Mutex
	art m17Artifacts
	// hitl is that machine's HITL book, folded from its rows and the marks made here.
	hitl   hitlBook
	cutoff *float64
	// cutoffFrom is where cutoff came from: "machine" (its own, kept across runs),
	// "own" (an older machine refused the ask: this run's first read), "" not yet settled.
	cutoffFrom string
	at         time.Time
	busy       bool
	gen        uint64
}

// m17RemoteAgents is remote-hitl.ts · remoteAgentsOf: the other machines'
// agents that want you, in their own fleet reads.
func (s *Store) m17RemoteAgents() []m17RemoteAgent {
	var out []m17RemoteAgent
	now := nowMs()
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.Local || m.Snapshot == nil {
			continue
		}
		book := s.m17RemoteBook(m.ID)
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
					since := *a.PhaseSince
					e.At, e.Since = since, &since
				}
				if e.Line == nil {
					e.Line = a.Task
				}
				// Its wait dismissed, or its face put off, with nothing new since (hitl-book.ts · agentHeld).
				if hitlAgentHeld(book, e.AgentID, e.Why, e.Since, now) {
					continue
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
		cutoff, book := log.cutoff, log.hitl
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
		for _, e := range m17InboxOf(all, book, cutoff, names, "", nil, nowMs()) {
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
		log = &m17RemoteLog{art: m17Artifacts{}}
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
	log.mu.Lock()
	settled := log.cutoffFrom != ""
	log.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		// Its book: the marks made there (and here), folded by that machine, and its
		// starting point with them, until that is settled. A machine with no book (an
		// older one) is asked for the starting point alone; no answer at all, again next time.
		var machineCut *float64
		var bookRows []hitlRow
		refused := false
		if b := calls.CallMachine(ctx, machineID, "GET", m17RemoteBookRoute, nil); b.Status == 200 {
			cut, rows, ok := hitlBookAnswer(b.Body)
			bookRows = rows
			if !settled {
				machineCut, refused = cut, !ok || cut == nil
			}
		} else if !settled {
			machineCut, refused = m17RemoteCutoffOf(calls.CallMachine(ctx, machineID, "GET", m17RemoteCutoffRoute, nil))
		}
		a := calls.CallMachine(ctx, machineID, "GET", m17RemoteEventsRoute, nil)
		var events []m17LogEvent
		// A read is the machine's when it answered 200 with a log (remote-hitl.ts · logOf).
		answered := false
		if a.Status == 200 && len(a.Body) > 0 {
			var body struct {
				Events []json.RawMessage `json:"events"`
			}
			var obj map[string]json.RawMessage
			answered = json.Unmarshal(a.Body, &obj) == nil && obj != nil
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
		if machineCut != nil && q.cutoffFrom == "" {
			// That machine's own starting point: the same on every run and every device.
			q.cutoff, q.cutoffFrom = machineCut, "machine"
		} else if refused && q.cutoffFrom == "" {
			q.cutoffFrom = "own"
		}
		if !answered {
			q.mu.Unlock()
			return // no answer: nothing known, the book not started
		}
		// An older machine keeps none: its first answer starts the book at its newest
		// change (0 for a log with none): what was there before is not news, what
		// comes after is (remote-hitl.ts · land, isArtifactChange).
		if q.cutoff == nil && q.cutoffFrom == "own" {
			newest := 0.0
			for _, e := range events {
				if _, change := m17Kinds[e.Type]; change {
					newest = maxFloat(newest, e.Timestamp)
				}
			}
			q.cutoff = &newest
		}
		if len(events) == 0 && len(bookRows) == 0 {
			q.mu.Unlock()
			return // nothing new: no frame to redraw
		}
		before := q.art.version
		m17FoldInto(&q.art, events)
		// The owner's own changes there are looks too; then the book's rows.
		rows := make([]hitlRow, 0, len(events)+len(bookRows))
		for _, e := range events {
			rows = append(rows, hitlRowOf(e))
		}
		book, booked := hitlFold(q.hitl, append(rows, bookRows...))
		q.hitl = book
		changed := q.art.version != before || booked
		q.mu.Unlock()
		if !changed {
			return
		}
		s.update(func() {})
	}()
}

// m17RemoteCutoffOf reads a machine's answer to GET api/hitl/cutoff: its starting
// point, or refused when it answered but has none (an older machine). No answer
// at all (status 0) is neither: it is asked again.
func m17RemoteCutoffOf(a source.MachineAnswer) (*float64, bool) {
	if a.Status == 0 {
		return nil, false
	}
	var body struct {
		Cutoff *float64 `json:"cutoff"`
	}
	if a.Status != 200 || json.Unmarshal(a.Body, &body) != nil || body.Cutoff == nil || math.IsNaN(*body.Cutoff) || math.IsInf(*body.Cutoff, 0) {
		return nil, true
	}
	return body.Cutoff, false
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

// m17RemoteSeen marks one artifact of another machine as looked at, there.
func (s *Store) m17RemoteSeen(machineID, id string, at float64) {
	if hitlItemSeenAt(s.m17RemoteBook(machineID), id) >= at {
		return
	}
	s.m17RemoteMarks(machineID, []hitlMark{hitlMarkRead("item", id, at)})
}

// m17RemoteBook is another machine's HITL book as this window holds it.
func (s *Store) m17RemoteBook(machineID string) hitlBook {
	if s.m17.remoteLogs == nil {
		return hitlBook{}
	}
	log := s.m17.remoteLogs[machineID]
	if log == nil {
		return hitlBook{}
	}
	log.mu.Lock()
	defer log.mu.Unlock()
	return log.hitl
}

// m17RemoteMarks folds marks into another machine's book here and writes them
// there (CallMachine POST api/hitl/marks, its allow-list's one write of them).
func (s *Store) m17RemoteMarks(machineID string, marks []hitlMark) {
	if s.m17.remoteLogs == nil {
		s.m17.remoteLogs = map[string]*m17RemoteLog{}
	}
	q := s.m17.remoteLogs[machineID]
	if q == nil {
		q = &m17RemoteLog{art: m17Artifacts{}}
		s.m17.remoteLogs[machineID] = q
	}
	q.mu.Lock()
	q.hitl, _ = hitlFold(q.hitl, hitlRowsOfMarks(marks))
	q.mu.Unlock()
	calls, ok := s.m17Calls()
	if !ok || s.ctx == nil || len(marks) == 0 {
		return
	}
	wire := make([]any, 0, len(marks))
	for _, m := range marks[:min(len(marks), hitlMarksMax)] {
		wire = append(wire, m.wire())
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		calls.CallMachine(ctx, machineID, "POST", m17RemoteMarksRoute, map[string]any{"marks": wire})
	}()
}

// m17RemoteTurnSeen reads an agent's reply on its own machine (remote-open.ts · readRemoteReply).
func (s *Store) m17RemoteTurnSeen(machineID, agentID string) {
	calls, ok := s.m17Calls()
	if !ok || s.ctx == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		calls.CallMachine(ctx, machineID, "POST", "api/terminal/"+url.PathEscape(agentID)+"/seen", nil)
	}()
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
	el := k.facePlate(c, 24, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Key(key).Label(label)
	return el.Children(func() {
		body()
	})
}

// m17RemoteMarks is a remote face's two marks (BarRemote.tsx · Marks;
// bar-groups.css · .zv-gf-ws, .zv-gf-mc): the workspace's badge at the foot
// left (p6Badge), the machine's initial on the seal at the foot right; and the
// seal's dashed ring 1px out (.zv-gf.remote's outline). radius is the face's.
func m17RemoteMarks(c *ui.Context, k Ink, icon *string, workspace, machine string, radius, back float32) {
	ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).IgnoreInput(true).Draw(func(p *ui.Painter, r ui.Rect) {
		// outline: 1.5 dashed, offset 1, in the seal (.zv-gf.remote).
		p7SealRing(p, r, radius, k.Seal)
	})
	p6Badge(c, k, icon, workspace, back)
	ui.Box(c).Absolute().Right(-4).Bottom(-4).Height(12).MinWidth(12).Padding(0, 2).Radius(k.R(6)).Background(k.Seal).
		Shadow(0, 0, 0, 1.5, k.shadow(k.Paper)).AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(func() {
		ui.Text(c, m17MachineMark(machine)).Font(p7UIMono).FontSize(8).FontWeight(700).TextColor(k.Paper).NoWrap().LineHeight(1).Margin(-3, 0, 0, 0).Translate(back, 0)
	})
}

// m17BarRemoteCard is BarAwayCard with a machine (BarRemote.tsx · RemoteAgentCard /
// RemoteItemCard): "in <workspace> · on <machine>", its Open going into that machine.
func (s *Store) m17BarRemoteCard(c *ui.Context, k Ink, b *m17BarCard, face rect, w, h float64) {
	open := func() {
		s.m17BarClose()
		s.enterMachine(machineIDOf(b.ID))
	}
	if b.Kind == "agent" {
		agents := s.m17RemoteAgents()
		if b.p7Agent != nil {
			agents = append(agents, *b.p7Agent) // the held copy, when the face has gone
		}
		for _, e := range agents {
			if m17RemoteFaceKey(e.MachineID, e.AgentID) != b.ID {
				continue
			}
			word := "replied"
			if e.Why == "waiting" {
				word = "needs you"
			}
			line := word
			if e.Line != nil && *e.Line != "" {
				line = word + " · " + *e.Line
			}
			agent := e
			status := map[bool]string{true: "waiting", false: "done"}[agent.Why == "waiting"]
			var hitl *m17HitlReason
			if r, ok := m17RemoteReasonOf(agent); ok {
				hitl = &r
			}
			if s.agentsChatEnabled() {
				s.m17AwayCard(c, k, b, face, w, h, m17Away{
					face:  func() { s.inkFace(c, FaceOf(agent.AgentID, agent.Harness, status, agent.Orch, "small"), 32, status) },
					title: agent.Name, where: agent.WorkspaceName, machine: agent.MachineName, key: "bar-remote-" + b.ID,
					openLabel: "Open workspace", open: func() {
						s.m17BarClose()
						s.enterMachine(agent.MachineID)
						if g := s.p6.guest; g != nil && g.id == agent.MachineID {
							g.chatJump = &agent
						}
					},
				})
				return
			}
			s.m17AwayCard(c, k, b, face, w, h, m17Away{
				face:  func() { s.inkFace(c, FaceOf(agent.AgentID, agent.Harness, status, agent.Orch, "small"), 32, status) },
				title: e.Name, where: e.WorkspaceName, machine: e.MachineName, line: line, key: "bar-remote-" + b.ID, open: open, hitl: hitl,
			})
			return
		}
	} else {
		for _, e := range s.p7HeldRemoteItems(s.m17RemoteItems()) {
			if m17RemoteFaceKey(e.MachineID, e.ID) != b.ID {
				continue
			}
			kind := "Note"
			if e.Kind == "browser" {
				kind = "Browser"
			}
			at := e.At
			item := e
			s.m17AwayCard(c, k, b, face, w, h, m17Away{
				// The card's face is the page as the face shows it (.zv-th), at the head's 32.
				face:  func() { p6ItemPage(c, k, item.ID, item.Kind) },
				title: e.Title, where: e.WorkspaceName, machine: e.MachineName, line: kind + " an agent changed",
				since: m17Since(&at, float64(time.Now().UnixMilli())), key: "bar-remote-" + b.ID, open: open,
			})
			return
		}
	}
	s.m17.bar = nil
}

// machineIDOf reads the machine out of a remote face's key (`remote:<machine>:<id>`).
func machineIDOf(key string) string {
	rest := strings.TrimPrefix(key, "remote:")
	if at := strings.IndexByte(rest, ':'); at >= 0 {
		return rest[:at]
	}
	return ""
}

// p7RoundRectPath adds a rounded rectangle to path, clockwise from its top
// edge (corner arcs as cubics), for strokes that must follow a box's corners.
func p7RoundRectPath(path *ui.Path, x, y, w, h, r float32) {
	r = min(r, w/2, h/2)
	c := r * 0.5523
	path.MoveTo(x+r, y).LineTo(x+w-r, y).
		CubeTo(x+w-r+c, y, x+w, y+r-c, x+w, y+r).LineTo(x+w, y+h-r).
		CubeTo(x+w, y+h-r+c, x+w-r+c, y+h, x+w-r, y+h).LineTo(x+r, y+h).
		CubeTo(x+r-c, y+h, x, y+h-r+c, x, y+h-r).LineTo(x, y+r).
		CubeTo(x, y+r-c, x+r-c, y, x+r, y).Close()
}

// p7HeldRemoteItems is bar-inbox.ts · withHeld for the machines' items: the
// open card's face stays where it stood, though opening it marked it seen.
func (s *Store) p7HeldRemoteItems(items []m17RemoteItem) []m17RemoteItem {
	b := s.m17.bar
	if b == nil || b.p7Item == nil {
		return items
	}
	for _, e := range items {
		if m17RemoteFaceKey(e.MachineID, e.ID) == b.ID {
			return items
		}
	}
	at := min(b.p7ItemAt, len(items))
	out := append(append(append([]m17RemoteItem{}, items[:at]...), *b.p7Item), items[at:]...)
	return out
}

// p7SealRing is .zv-gf.remote's outline: 1.5 dashed in col, 1 off the face r, painted
// 1 at x1. Round (an agent's face) it is Blink's one dashed circle (p8DashedCircle); a
// page's face, its one dashed rounded rect (below).
func p7SealRing(p *ui.Painter, r ui.Rect, radius float32, col ui.Color) {
	w := float32(1) // the 1.5 is painted 1 at x1
	o := float32(1)
	if 2*radius >= min(r.W, r.H) {
		// r is the face's padding box: the outline stands off its border box, 1 further out.
		p8DashedCircle(p, r.X+r.W/2, r.Y+r.H/2, r.W/2+1+o+w/2, w, col)
		return
	}
	// A page's face: Blink strokes the outline's rounded rect as one closed dashed path down the
	// middle of the painted line (as the circle above), dashes 3w with the gap that fits a whole
	// number round it (SelectBestDashGap), from where Skia starts a rounded rect — the top edge, past
	// its left corner — with a dash (both shots agree: phase 0–0.25 best, 3.78 -> 2.62, 4.51 -> 3.60).
	box := ui.Rect{X: r.X - o - w, Y: r.Y - o - w, W: r.W + 2*(o+w), H: r.H + 2*(o+w)}
	rad := radius + o + w/2
	var line ui.Path
	p7RoundRectPath(&line, box.X+w/2, box.Y+w/2, box.W-w, box.H-w, rad)
	length := 2*(box.W-w+box.H-w) - (8-2*math.Pi)*rad
	gap := blinkDashGap(float64(length), 3*float64(w), 2*float64(w), true)
	p.StrokePath(line.Cap(ui.ButtCap).Dash(0, 3*w, gap), w, col)
}
