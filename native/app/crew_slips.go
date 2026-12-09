package app

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The Agents stop's live agents as slips over the crew (owner 12-09, L65; demo rounds
// outputs/agents-reply-strips/demo12.html). An agent that works, waits on the owner or holds
// an unread reply leaves the crew and stands at the top as a slip, its face in the round left
// end: one whole line, in the order their turns began, oldest on top. Its prompt line names who
// sent it ("You:", or the agent that asked it with cookrew ask). A first press on its face opens
// the slip a little taller with the latest turn as a conversation, the sender on the right and
// the agent under it on the left; a second press goes to the agent's full view. Closing a done
// agent's slip is reading it (turn:seen): it goes idle and back to the crew, first in line.
// The crew under it holds only the resting and the offline, the most recently rested first.
var crewSlipsOn = true

// slipsOn is whether this store's Agents stop draws slips (tests of the old crew turn the switch off; crew_slips_main_test.go).
func (s *Store) slipsOn() bool { return crewSlipsOn || s.slips.force }

// crewSlips is the slips' state on the Store.
type crewSlips struct {
	// open is the agent whose slip a press on its face opened ("" none).
	open string
	// scroll is how far the Agents page (slips over the crew) is scrolled.
	scroll ui.ScrollState
	// asks is who asked each agent lately (cable:signal ask; to → marks, newest last).
	asks map[string][]askMark
	// heard is the prompts each agent was sent since its reply was last read, as they came.
	heard map[string]*slipHeard
	// force: a test's store draws slips while the old crew's tests run without them.
	force bool
	// hist is each slip's turns from the ledger, read again when its turn moves on.
	hist map[string]*slipHist
}

// slipHist is an agent's ledger of turns as a slip reads it (turn:list), and the turn it was read at.
type slipHist struct {
	records []source.TurnRecord
	at      string
}

// slipHeard is one agent's prompts heard live this round, the last one, and its phase.
type slipHeard struct {
	prompts     []roundPrompt
	last, phase string
}

// roundPrompt is one prompt of a round: what was sent, when (epoch ms), and the asking agent ("" the owner).
type roundPrompt struct {
	text string
	at   float64
	from string
}

// askMark is one cable:signal ask as the slips keep it: who asked, and when (epoch ms).
type askMark struct {
	from string
	at   float64
}

// slipAskWindow is how far before a turn's start an ask still counts as its prompt (ms):
// the signal is minted when the prompt is in the receiver's pane, the turn starts on it.
const slipAskWindow = 15000

// heardCableSignal keeps who asked whom (src/shared/cable-signal.ts · CableSignal).
func (s *Store) heardCableSignal(payload json.RawMessage) {
	var sig struct {
		From string  `json:"from"`
		To   string  `json:"to"`
		Kind string  `json:"kind"`
		At   float64 `json:"at"`
	}
	if json.Unmarshal(payload, &sig) != nil || sig.Kind != "ask" || sig.From == "" || sig.To == "" {
		return
	}
	if s.slips.asks == nil {
		s.slips.asks = map[string][]askMark{}
	}
	marks := append(s.slips.asks[sig.To], askMark{from: sig.From, at: sig.At})
	s.slips.asks[sig.To] = marks[max(0, len(marks)-20):]
}

// slipHeardActivity keeps the prompts an agent is sent as they come, the appended ones too: a
// round runs from the prompt after its reply was read (its phase "idle") to the next read.
func (s *Store) slipHeardActivity(a Activity) {
	if s.slips.heard == nil {
		s.slips.heard = map[string]*slipHeard{}
	}
	h := s.slips.heard[a.TerminalID]
	if h == nil {
		h = &slipHeard{}
		s.slips.heard[a.TerminalID] = h
	}
	was := h.phase
	h.phase = a.Phase
	if a.Prompt == nil || !realPrompt(*a.Prompt) || strings.TrimSpace(*a.Prompt) == h.last {
		return
	}
	text := strings.TrimSpace(*a.Prompt)
	h.last = text
	if was == "idle" {
		h.prompts = nil // the last reply was read: a new round
	}
	h.prompts = append(h.prompts, roundPrompt{text: text, at: float64(time.Now().UnixMilli())})
}

// slipLive is whether a stands as a slip: working, waiting, done or failed, gone offline with a
// reply no one has read, or opened from the crew.
func (s *Store) slipLive(a FleetAgent) bool {
	switch s.statusOf(a) {
	case "working", "waiting", "done", "failed":
		return true
	}
	return a.ID == s.slips.open || s.slipUnreadOffline(a)
}

// slipUnreadOffline is an agent gone offline before its last reply was read (owner 12-09: "the
// person has not read it, and it went off to sleep"): the feed's offline beats its unread, so the
// terminal's last report or its ledger says so. Resting is read (the board's done); only offline asks.
func (s *Store) slipUnreadOffline(a FleetAgent) bool {
	if a.Phase != "offline" {
		return false
	}
	if act, ok := s.Activity[a.ID]; ok && act.Phase == "replied" {
		return true
	}
	recs := s.slipTurns(a)
	for i := len(recs) - 1; i >= 0; i-- {
		if strings.TrimSpace(recs[i].Reply) != "" {
			return recs[i].SeenAt == nil
		}
	}
	return false
}

// slipSince is when a's turn began (epoch ms on its machine), for the slips' order.
func (s *Store) slipSince(a FleetAgent) float64 {
	if act := s.activityOf(a); act != nil && act.TurnStartedAt != nil {
		return *act.TurnStartedAt
	}
	if a.PhaseSince != nil {
		return *a.PhaseSince
	}
	return 0
}

// slipSplit is the workspace's live agents in turn order, and a copy of it holding only the
// resting (most recently rested first) and then the offline, for the crew under the slips.
func (s *Store) slipSplit(ws *FleetWorkspace) ([]FleetAgent, *FleetWorkspace) {
	var live, idle, off []FleetAgent
	for _, a := range ws.Agents {
		switch {
		case s.slipLive(a):
			live = append(live, a)
		case a.Phase == "offline":
			off = append(off, a)
		default:
			idle = append(idle, a)
		}
	}
	sort.SliceStable(live, func(i, j int) bool { return s.slipSince(live[i]) < s.slipSince(live[j]) })
	since := func(a FleetAgent) float64 {
		if a.PhaseSince != nil {
			return *a.PhaseSince
		}
		return 0
	}
	recent := func(xs []FleetAgent) {
		sort.SliceStable(xs, func(i, j int) bool { return since(xs[i]) > since(xs[j]) })
	}
	recent(idle)
	recent(off)
	rest := *ws
	rest.Agents = append(idle, off...)
	return live, &rest
}

// slipFacePress is a press on a face, in a slip or in the crew: the first opens its slip,
// the second (on the slip already open) goes to its full view.
func (s *Store) slipFacePress(id string) {
	if s.slips.open == id {
		s.openFull(id)
		return
	}
	s.slipClose()
	s.slips.open = id
}

// slipClose closes the open slip; a done agent's is then read, and goes back to the crew.
func (s *Store) slipClose() {
	id := s.slips.open
	if id == "" {
		return
	}
	s.slips.open = ""
	if a := s.slipAgent(id); a != nil && (s.statusOf(*a) == "done" || s.slipUnreadOffline(*a)) {
		s.m17TurnSeen(id)
		if h := s.slips.hist[id]; h != nil {
			h.at = "-" // read again: its seenAt moved
		}
	}
}

func (s *Store) slipAgent(id string) *FleetAgent {
	if ws := s.openWorkspace(); ws != nil {
		for i := range ws.Agents {
			if ws.Agents[i].ID == id {
				return &ws.Agents[i]
			}
		}
	}
	return nil
}

// askerAt is the agent that asked id with cookrew ask at about the moment at (epoch ms), or "".
func (s *Store) askerAt(id string, at float64) string {
	best, gap := "", float64(slipAskWindow)
	for _, m := range s.slips.asks[id] {
		if d := at - m.at; d >= -slipAskWindow && d <= slipAskWindow && max(d, -d) <= gap {
			best, gap = m.from, max(d, -d)
		}
	}
	return best
}

func agentIn(ws *FleetWorkspace, id string) *FleetAgent {
	for i := range ws.Agents {
		if ws.Agents[i].ID == id {
			return &ws.Agents[i]
		}
	}
	return nil
}

// slipRole is the role a's card holds: its name, and whether it is for this session only.
func (s *Store) slipRole(id string) (string, bool) {
	n := s.cardNode(id)
	switch {
	case n == nil:
	case n.SessionRole != nil:
		return n.SessionRole.Name, true
	case n.Role != nil:
		return *n.Role, false
	}
	return "", false
}

// slipAgo is a short age that fits the slip's round end: now, 4m, 5h, 9d.
func slipAgo(ms float64) string {
	if ms <= 0 {
		return ""
	}
	m := int(time.Since(time.UnixMilli(int64(ms))).Minutes())
	switch {
	case m < 1:
		return "now"
	case m < 60:
		return fmt.Sprintf("%dm", m)
	case m < 48*60:
		return fmt.Sprintf("%dh", m/60)
	}
	return fmt.Sprintf("%dd", m/(24*60))
}

var slipIn = ui.ElementTransition{Duration: 260 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
	Enter: &ui.Motion{Y: -8, Opacity: 0}}

// stopAgentsSlips is the Agents stop with slips: one page that scrolls, the live agents' slips
// on top and the crew of the resting and the offline under them, its faces at their own size
// (owner 12-09: no zooming the crew to fit; the same size as the slips' faces).
func (s *Store) stopAgentsSlips(c *ui.Context, k Ink, full *FleetWorkspace, w, h float64, narrow bool) {
	live, ws := s.slipSplit(full)
	s.roleFacesFrame()
	var crew zoom.Crew
	crewH, K := 0.0, cam{}
	if len(ws.Agents) > 0 {
		crew = zoom.CrewOf(agentsOf(ws), narrow, s.crewCols, nil)
		sc := 1.0
		if narrow {
			// A phone's slip face is 50: the crew's 64 faces come down to it, or to the width.
			sc = min(zoom.P6PhoneCrew(crew, w, h, 0).S, 50.0/64)
		} else if crew.Box.W > 0 {
			sc = min(1, (w-s.crewLeft-48)/crew.Box.W)
		}
		lo, hi := 0.0, 0.0
		for i, a := range ws.Agents {
			p := crew.At[a.ID]
			if i == 0 || p.Y < lo {
				lo = p.Y
			}
			if i == 0 || p.Y > hi {
				hi = p.Y
			}
		}
		// The head stands 90 over the top row; a face, its name and its role take 110 under a row's centre.
		headRoom, foot := 130.0, 120.0
		crewH = (hi-lo+headRoom+foot)*sc + 90 // and the dock's room at the foot
		K = s.m15Cam(StopAgents, cam{sc, s.crewLeft + (w-s.crewLeft)/2, (headRoom - lo) * sc})
	}
	ui.Scroll(c.Key("agents-page")).Absolute().Left(0).Top(f32(s.crewTop)).Size(f32(w), f32(h-s.crewTop)).TrackScroll(&s.slips.scroll).Children(func() {
		ui.Column(c).Width(f32(w)).Children(func() {
			s.crewSlipsColumn(c, k, full, live, w, narrow)
			if crewH > 0 {
				// A press on the crew's ground closes an open slip.
				ui.Box(c.Key("agents-crew")).Size(f32(w), f32(crewH)).OnClick(func() {
					if s.slips.open != "" {
						s.slipClose()
					}
				}).Children(func() {
					s.crewBody(c, k, ws, crew, nil, K, w, crewH, narrow)
				})
			}
		})
	})
	// The ages on the slips move on.
	c.After(30 * time.Second)
}

// crewSlipsColumn is the live agents' slips in the page's flow, over the crew.
func (s *Store) crewSlipsColumn(c *ui.Context, k Ink, ws *FleetWorkspace, live []FleetAgent, w float64, narrow bool) {
	// On a desk the crew's view tools (3 · 4 · 5, the screen) stand at the stage's top right: the slips start under them.
	side, top := 28.0, 56.0
	if narrow {
		side, top = 10, 50 // under the phone's view tools
	}
	if len(live) == 0 {
		return
	}
	room := w - s.crewLeft - 2*side
	width := min(room, 1040)
	x := s.crewLeft + side + (room-width)/2
	ui.Column(c).Width(f32(width)).Gap(10).Margin(f32(top), 0, 4, f32(x)).Children(func() {
		for _, a := range live {
			s.slip(c, k, ws, a, f32(width), narrow)
		}
	})
}

// slip is one live agent's slip: its face in the round left end, its words, a round right end.
func (s *Store) slip(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, width float32, narrow bool) {
	status := s.statusOf(a)
	unreadOff := s.slipUnreadOffline(a)
	if unreadOff {
		status = "done" // its reply waits to be read; that it sleeps is said beside
	}
	open := s.slips.open == a.ID
	end := float32(76)
	if narrow {
		end = 60
	}
	face := end - 10
	inked := s.faceStatus(a.ID, status)
	word, tone := s.shownWord(a.ID, status, StatusWord(status))
	if unreadOff {
		word = "done · offline"
	}
	col, weight := stateColor(k, status)
	col = toneColor(k, tone, col)
	turn := TurnViewOf(s.activityOf(a))
	row := ui.Row(c.Key("slip-"+a.ID)).Width(width).MinHeight(end).Radius(k.R(end/2)).Background(k.Card).
		Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Transition(slipIn)
	if open {
		row = row.AlignItems(ui.Start).InsetShadow(0, 0, 0, 1, k.Hair2)
	} else {
		row = row.AlignItems(ui.Center)
	}
	row.Children(func() {
		// The face, round in the slip's round end; its press opens, its second the full view.
		ui.Box(c).Size(end, end).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			fb := ui.Box(c).Size(face, face).Radius(k.FaceR(face/2)).Background(k.Paper).Shadow(0, 2, 8, 0, k.shadow(k.Shadow)).Children(func() {
				s.avatarLive(c, FaceOf(a.ID, a.Harness, inked, a.Orch, weightFor(face)), face, inked, s.p6FaceNow())
				s.faceMarks(c, k, a.ID, status, face, weightFor(face))
			}).Key("slip-face-" + a.ID).Label(a.Name + ", " + word).OnClick(func() { s.slipFacePress(a.ID) })
			if s.agentTakesDrops(fb, a.ID, a.Name) {
				fb.Border(2, k.Gold)
			}
			s.cardMenuPress(fb, a.ID)
		})
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Padding(10, 6, 10, 4).Gap(3).Children(func() {
			s.slipHead(c, k, a, word, col, weight, turn)
			if open {
				s.slipOpenBody(c, k, ws, a, status, turn, width-2*end, narrow)
			} else {
				s.slipLines(c, k, ws, a, status, turn)
			}
		})
		ui.Box(c).Size(end, end).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			s.slipKnob(c, k, a, status, open, end, turn)
		})
	})
}

// slipHead is the slip's first line: its name, its role, its state and how long it has been in it.
func (s *Store) slipHead(c *ui.Context, k Ink, a FleetAgent, word string, col ui.Color, weight int, turn TurnView) {
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, a.Name).Font(k.face()).FontSize(15).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1)
		if role, dashed := s.slipRole(a.ID); role != "" {
			b := ui.Row(c).Padding(0, 6).Radius(k.R(999)).Background(k.Paper).Border(1, k.SealText)
			if dashed {
				b.BorderStyle(ui.BorderDashed)
			}
			b.Children(func() {
				ui.Text(c, Caps(role)).Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.SealText).NoWrap()
			})
		}
		ui.Text(c, word).Font(Mono).FontSize(11).FontWeight(weight).TextColor(col).NoWrap()
		if ago := slipAgo(s.slipSince(a)); ago != "" {
			ui.Text(c, ago).Font(Mono).FontSize(11).TextColor(k.Muted).NoWrap()
		}
		if s.slips.open == a.ID {
			// The card's ✓ and – (owner 12-05: read, later), as the bar's card has them.
			ui.Row(c).Gap(m17ButtonGap).Children(func() { s.m17HitlButtons(c, k, m17LocalReason(a), m17WaitX) })
		}
	})
}

// slipTurns is a's turns from its ledger, read when the slip first shows and again each time its
// turn moves on (another turn, or this one ending).
func (s *Store) slipTurns(a FleetAgent) []source.TurnRecord {
	if s.slips.hist == nil {
		s.slips.hist = map[string]*slipHist{}
	}
	h := s.slips.hist[a.ID]
	if h == nil {
		h = &slipHist{at: "-"}
		s.slips.hist[a.ID] = h
	}
	at := a.Phase
	if act := s.activityOf(a); act != nil {
		at = fmt.Sprint(act.TurnCount, act.Phase)
	}
	if src, ok := s.src.(source.Turns); ok && h.at != at {
		h.at = at
		id := a.ID
		cardCall(s, func(ctx context.Context) ([]source.TurnRecord, error) { return src.ListTurns(ctx, id) }, func(list []source.TurnRecord, err error) {
			if err == nil {
				h.records = list
			}
		})
	}
	return h.records
}

// realPrompt is a prompt a person or an agent sent: not a background task's notice, nor the
// summary a harness writes in when it carries a session on past its context.
func realPrompt(p string) bool {
	t := strings.TrimSpace(p)
	return t != "" && !isHarnessNotice(&p) && !strings.HasPrefix(t, "This session is being continued from a previous conversation")
}

// slipRound is the slip's round: every prompt the agent was sent since its reply was last read —
// whoever sent it, appended or not; a background task's notice starts a turn but is no one's prompt
// — and, once it is done, the newest reply. The ledger gives the round's start (its last read
// reply, seenAt) and the prompts it recorded; the ones heard live add those it has not.
func (s *Store) slipRound(a FleetAgent, status string, turn TurnView) ([]roundPrompt, string) {
	recs := s.slipTurns(a)
	start := 0
	for i := len(recs) - 1; i >= 0; i-- {
		if recs[i].SeenAt != nil {
			start = i + 1
			break
		}
	}
	var out []roundPrompt
	seen := map[string]bool{}
	add := func(p roundPrompt) {
		if seen[p.text] {
			return
		}
		seen[p.text] = true
		p.from = s.askerAt(a.ID, p.at)
		out = append(out, p)
	}
	for _, r := range recs[start:] {
		if realPrompt(r.Prompt) {
			add(roundPrompt{text: strings.TrimSpace(r.Prompt), at: r.StartedAt})
		}
	}
	if h := s.slips.heard[a.ID]; h != nil {
		for _, p := range h.prompts {
			add(p)
		}
	}
	if len(out) == 0 {
		switch {
		case turn.Ask != nil && realPrompt(*turn.Ask):
			add(roundPrompt{text: strings.TrimSpace(*turn.Ask)})
		case a.Task != nil && realPrompt(*a.Task):
			add(roundPrompt{text: strings.TrimSpace(*a.Task)})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].at < out[j].at })
	if len(out) > slipRoundMax {
		out = out[len(out)-slipRoundMax:]
	}
	if status == "working" || status == "waiting" {
		return out, ""
	}
	for i := len(recs) - 1; i >= start && i >= 0; i-- {
		if r := strings.TrimSpace(recs[i].Reply); r != "" {
			return out, r
		}
	}
	return out, slipSaid(a, turn)
}

// slipRoundMax is how many of a round's prompts a slip keeps (the newest).
const slipRoundMax = 12

// slipPromptLine is one prompt of a closed slip: who sent it, and its words on one line.
func (s *Store) slipPromptLine(c *ui.Context, k Ink, ws *FleetWorkspace, p roundPrompt) {
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		s.slipSenderMark(c, k, agentIn(ws, p.from), 18)
		ui.Text(c, strings.Join(strings.Fields(p.text), " ")).FontSize(13.5).TextColor(k.Ink).SingleLine().Shrink(1)
	})
}

// slipLines is a closed slip's words: "[sender]: prompt", then what it does, asks or said.
func (s *Store) slipLines(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView) {
	prompts, said := s.slipRound(a, status, turn)
	if n := len(prompts); n > 3 {
		ui.Text(c, fmt.Sprintf("+%d earlier", n-3)).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
		prompts = prompts[n-3:]
	}
	for _, p := range prompts {
		s.slipPromptLine(c, k, ws, p)
	}
	switch status {
	case "working":
		if n := len(turn.Tools); n > 0 {
			ui.Text(c, "›_ "+turn.Tools[n-1]).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine()
		} else if turn.Latest != nil && turn.Latest.Text != "" {
			ui.Text(c, turn.Latest.Text).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine()
		}
	case "waiting":
		if v := s.m17BarWait(a); v != nil && v.choice != nil {
			ui.Text(c, strings.Join(strings.Fields(v.choice.Question), " ")+fmt.Sprintf("  · %d choices", len(v.choice.Options))).
				FontSize(13.5).FontWeight(600).TextColor(k.Wait).MaxLines(2)
		} else if turn.Latest != nil {
			ui.Text(c, turn.Latest.Text).FontSize(13.5).TextColor(k.Wait).MaxLines(2)
		}
	default:
		if said != "" {
			ui.Text(c, strings.Join(strings.Fields(said), " ")).FontSize(13.5).TextColor(k.Ink).MaxLines(2)
		}
	}
}

// slipSaid is the reply a turn ended on.
func slipSaid(a FleetAgent, turn TurnView) string {
	switch {
	case turn.Latest != nil && turn.Latest.Full != "":
		return strings.TrimSpace(turn.Latest.Full)
	case turn.Latest != nil:
		return strings.TrimSpace(turn.Latest.Text)
	case a.Reply != nil:
		return strings.TrimSpace(*a.Reply)
	}
	return ""
}

// slipSenderMark is who sent a prompt: the asking agent's face and name, or You.
func (s *Store) slipSenderMark(c *ui.Context, k Ink, from *FleetAgent, d float32) {
	ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
		if from == nil {
			ui.Text(c, "You:").Font(Mono).FontSize(12.5).FontWeight(600).TextColor(k.SealText).NoWrap()
			return
		}
		ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
			s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
		})
		ui.Text(c, from.Name+":").Font(Mono).FontSize(12.5).FontWeight(600).TextColor(k.Ink).NoWrap()
	})
}

// slipOpenBody is an open slip: the latest turn as a conversation — the sender's prompt on the
// right, the agent's work, question or reply under it on the left, what is queued after it —
// then its pages and its reply box.
func (s *Store) slipOpenBody(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView, room float32, narrow bool) {
	bubbleW := room * 0.82
	prompts, said := s.slipRound(a, status, turn)
	ui.Column(c).Gap(8).Padding(6, 0, 4, 0).Children(func() {
		for _, p := range prompts {
			s.slipAsked(c, k, agentIn(ws, p.from), p.text, bubbleW, false)
		}
		var body func()
		switch status {
		case "working":
			line := ""
			if n := len(turn.Tools); n > 0 {
				line = "›_ " + turn.Tools[n-1]
			} else if turn.Latest != nil {
				line = turn.Latest.Text
			}
			if line != "" {
				body = func() { ui.Text(c, line).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine() }
			}
		case "waiting":
			if v := s.m17BarWait(a); v != nil && v.choice != nil {
				body = func() { s.slipWaitMenu(c, k, a, v, bubbleW-22) }
			} else if turn.Latest != nil {
				q := turn.Latest.Text
				body = func() { ui.Text(c, q).FontSize(13.5).FontWeight(600).TextColor(k.Wait).Wrap() }
			}
		default:
			if said != "" {
				body = func() { ui.Text(c, said).FontSize(13.5).TextColor(k.Ink).Wrap().MaxLines(24) }
			}
		}
		if body != nil {
			ui.Row(c).Children(func() {
				ui.Column(c).MaxWidth(bubbleW).Padding(6, 11).Radius(k.R(14)).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(body)
			})
		}
		// Typed in its box while it works: it goes in when this turn ends.
		if turn.PendingInput != nil && strings.TrimSpace(*turn.PendingInput) != "" {
			s.slipAsked(c, k, nil, strings.TrimSpace(*turn.PendingInput), bubbleW, true)
		}
	})
	if thumbs := s.p4AgentThumbs(a); len(thumbs) > 0 {
		one := func(v float64) float32 { return float32(v) }
		ui.Row(c).Gap(9).Margin(4, 0, 0, 0).Children(func() {
			for _, it := range thumbs[:min(3, len(thumbs))] {
				tint := ParseColor(it.Tint)
				if it.Tint == "" {
					tint = k.tintFill(it.ID)
				}
				id := it.ID
				p4SmallPage(c, k, one, it, tint).Label("Open " + it.Kind + ": " + it.Title).Tooltip(it.Title).OnClick(func() { s.openItem(id) })
			}
		})
	}
	wide := float64(min(room-12, 620))
	ui.Box(c).Size(f32(wide), 30).Margin(8, 0, 4, 0).Children(func() {
		s.replyBox(c, k, a, func(v float64) float32 { return float32(v) }, wide, 0, 0)
	})
	ui.Box(c).Padding(2, 0).Label("full view").OnClick(func() { s.openFull(a.ID) }).Children(func() {
		ui.Text(c, Caps("full view ↗")).Font(Mono).FontSize(9).LetterSpacing(0.54).TextColor(k.Muted).NoWrap()
	})
}

// slipWaitMenu is what a waiting agent asks, as its card shows it (m17_bar.go · waitCardLook): the
// question, the steps of a several-question menu, and its rows, a press on one answering.
func (s *Store) slipWaitMenu(c *ui.Context, k Ink, a FleetAgent, v *waitView, w float32) {
	ch := v.choice
	ui.Column(c).Width(w).Gap(6).Children(func() {
		p4Lines(c, ch.Question, ui.Span{Font: k.face(), Size: 13.5, Weight: 600, Color: k.Ink}, w, 13.5*1.3, 0)
		if ch.Steps != nil {
			step := func(glyph, label string, dir int) {
				ui.Text(c, glyph).Font(Mono).FontSize(12).TextColor(k.Ink).Padding(0, 6).Label(label).OnClick(func() {
					s.answerMenu(a.ID, ch, map[string]any{"kind": "step", "dir": dir}, nil)
					delete(s.pr.answers, a.ID)
				})
			}
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				step("‹", "Previous question", -1)
				ui.Text(c, itoa(ch.Steps.Done)+" of "+itoa(ch.Steps.Total)+" answered").Font(Mono).FontSize(10).TextColor(k.InkSoft)
				step("›", "Next question", 1)
			})
		}
		ui.Column(c).Width(w).Gap(5).Children(func() {
			for i := range ch.Options {
				r := waitRowLook(c, k, func(v float64) float32 { return float32(v) }, v, i, true)
				if v.sent != noneSent {
					continue
				}
				index := i
				r.OnClick(func() { s.tapRow(a.ID, index) })
			}
		})
		if s.pr.failed != "" {
			ui.Text(c, s.pr.failed).Font(Mono).FontSize(10).TextColor(k.Wait).Wrap()
		}
	})
}

// slipAsked is a prompt on the right of an open slip: the bubble, its sender's face beside it,
// the sender's name over it; queued ones dimmed, marked as waiting their turn.
func (s *Store) slipAsked(c *ui.Context, k Ink, from *FleetAgent, text string, maxW float32, queued bool) {
	name := "You"
	if from != nil {
		name = from.Name
	}
	row := ui.Row(c).Justify(ui.End).Gap(7).AlignItems(ui.End)
	if queued {
		row = row.Opacity(0.6)
	}
	row.Children(func() {
		ui.Column(c).AlignItems(ui.End).Gap(2).Children(func() {
			ui.Text(c, name).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			ui.Row(c).MaxWidth(maxW).Gap(6).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
				if queued {
					ui.Text(c, "QUEUED").Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.Muted).NoWrap()
				}
				ui.Text(c, text).FontSize(13.5).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1)
			})
		})
		d := float32(24)
		ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if from == nil {
				ui.Text(c, "Y").Font(Mono).FontSize(11).FontWeight(700).TextColor(k.OnSeal)
				return
			}
			s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
		})
	})
}

// slipKnob is the slip's round right end: how long it works, that it needs the owner, the
// reply to read; on an open slip what closes it (✓ reads a done one).
func (s *Store) slipKnob(c *ui.Context, k Ink, a FleetAgent, status string, open bool, end float32, turn TurnView) {
	d := end - 22
	glyph, color, size, label := "", k.InkSoft, float32(12), ""
	switch {
	case open && status == "done":
		glyph, color, size, label = "✓", k.Moss, 18, "Read, and let it rest"
	case open:
		glyph, color, size, label = "×", k.InkSoft, 18, "Close"
	case status == "waiting":
		glyph, color, size, label = "!", k.Wait, 20, a.Name+" needs you"
	case status == "done" || status == "failed":
		glyph, color, size, label = "Read", k.Moss, 11, "Read "+a.Name+"'s reply"
	default:
		glyph, label = slipAgo(s.slipSince(a)), a.Name+" is working"
		if glyph == "" {
			glyph, size = "…", 16
		}
	}
	knob := ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).InsetShadow(0, 0, 0, 1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Key("slip-knob-" + a.ID).Label(label).Children(func() {
		ui.Text(c, glyph).Font(Mono).FontSize(size).FontWeight(600).TextColor(color).NoWrap()
	})
	switch {
	case open:
		knob.OnClick(s.slipClose)
	case status == "done" || status == "failed" || status == "waiting":
		knob.OnClick(func() { s.slipFacePress(a.ID) })
	}
}
