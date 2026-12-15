package app

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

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
	// restOpen: the resting and the offline are shown in full under the room's head.
	restOpen bool
	// pull is the page's pull past its top, which shows them.
	pull ui.RefreshState
	// read is the offline agents whose reply was read here: their dead terminal never reports it.
	read map[string]bool
	// more is the open slips shown in full (more); an open slip is card-sized until then (less).
	more map[string]bool
	// jump is the message to bring into sight on the next frame, flash the one to light (a press in the HITL box).
	jump, flash string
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
	started     float64
	// roundStart stays fixed when a prompt is appended during Working; roundKnown says a
	// real prompt opened this round, so a round left over from an older build is not trusted.
	roundStart float64
	roundKnown bool
	// real: the turn in hand was sent by someone (not a notice); closed: it was answered, so the next prompt starts a round.
	real, closed bool
}

// roundPrompt is one prompt of a round: what was sent, when (epoch ms), and the asking agent ("" the
// owner); name is a signed sender not in this room.
type roundPrompt struct {
	text string
	at   float64
	from string
	name string
}

// senderLine is a prompt's signature, as cookrew ask and recruit sign it (shared/ask-sender.ts).
var senderLine = regexp.MustCompile(`^\[from: ([^\]\r\n]{1,120})\](?:[ \t]+|[ \t]*\r?\n)`)

// splitSender is who signed text and text without the signature ("" when unsigned).
func splitSender(text string) (string, string) {
	m := senderLine.FindStringSubmatchIndex(text)
	if m == nil {
		return "", text
	}
	return strings.TrimSpace(text[m[2]:m[3]]), text[m[1]:]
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

// slipHeardActivity keeps the prompts an agent is sent as they come, the appended ones too. A round
// ends when the agent replies to a prompt someone sent (owner 12-09: "a whole round is only once the
// agent has replied; all else is prompts"); a background notice's turn does not end it.
func (s *Store) slipHeardActivity(a Activity) {
	if s.slips.heard == nil {
		s.slips.heard = map[string]*slipHeard{}
	}
	h := s.slips.heard[a.TerminalID]
	if h == nil {
		h = &slipHeard{}
		s.slips.heard[a.TerminalID] = h
	}
	previous := h.phase
	if a.Phase != previous && (a.Phase == "replied" || a.Phase == "idle") && h.real {
		h.closed = true
	}
	newStart := a.TurnStartedAt != nil && *a.TurnStartedAt > h.started
	if a.TurnStartedAt != nil {
		h.started = *a.TurnStartedAt
	}
	h.phase = a.Phase
	at := float64(time.Now().UnixMilli())
	if newStart {
		at = h.started
	}
	// Work starting after rest ends the span before it: the active view is one
	// idle-to-idle span (owner 12-12), whether a prompt or a monitor woke it.
	if (a.Phase == "thinking" || a.Phase == "waiting") && (previous == "idle" || previous == "replied") {
		h.roundStart, h.roundKnown = at, true
	}
	// The same words are a new prompt when they start a turn (owner 12-11: a follow-up sent
	// while it works is appended to the round); a monitor waking with the turn's own start is not.
	if a.Prompt == nil || strings.TrimSpace(*a.Prompt) == h.last && !newStart {
		return
	}
	text := strings.TrimSpace(*a.Prompt)
	h.last = text
	h.real = realPrompt(text)
	if !h.real {
		return
	}
	if h.closed {
		h.prompts, h.closed = nil, false // answered: a new round
	}
	h.prompts = append(h.prompts, roundPrompt{text: text, at: at})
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
	if a.Phase != "offline" || s.slips.read[a.ID] {
		return false
	}
	// The ledger says whether its last reply was read; the dead terminal's last report cannot
	// learn it (owner 12-09: Alma x Poteto's read would not close).
	recs := s.slipTurns(a)
	for i := len(recs) - 1; i >= 0; i-- {
		if strings.TrimSpace(recs[i].Reply) != "" {
			return recs[i].SeenAt == nil
		}
	}
	act, ok := s.Activity[a.ID]
	return ok && act.Phase == "replied"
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

// slipJump goes to an agent's slip on the Agents page, opens it and brings it into sight.
func (s *Store) slipJump(id string) {
	if s.stop != StopAgents || s.full != "" {
		s.openFull("")
		s.goStop(StopAgents)
	}
	if s.slips.open != id {
		s.slipClose()
		s.slips.open = id
	}
	s.slips.jump = id
}

// slipClose closes the open slip; a done agent's is then read, and goes back to the crew.
func (s *Store) slipClose() {
	id := s.slips.open
	if id == "" {
		return
	}
	s.slips.open = ""
	if a := s.slipAgent(id); a != nil && (s.statusOf(*a) == "done" || s.slipUnreadOffline(*a)) {
		if a.Phase == "offline" {
			if s.slips.read == nil {
				s.slips.read = map[string]bool{}
			}
			s.slips.read[id] = true
		}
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

// recruiterOf is the card that recruited id, when text is the brief it was recruited with: the
// workspace keeps both, so the sender outlives a restart that forgets the cable's signals (owner
// 12-10: an agent's prompt to another was taken for the owner's).
func (s *Store) recruiterOf(id, text string) string {
	n := s.cardNode(id)
	if n == nil || n.RecruitedBy == nil || *n.RecruitedBy == "" || n.Brief == "" {
		return ""
	}
	if strings.Join(strings.Fields(n.Brief), " ") != strings.Join(strings.Fields(text), " ") {
		return ""
	}
	return *n.RecruitedBy
}

// senderAgent is who sent p as the slip draws it: the agent in this room, or one signed from elsewhere.
func senderAgent(ws *FleetWorkspace, p roundPrompt) *FleetAgent {
	if a := agentIn(ws, p.from); a != nil {
		return a
	}
	if p.name != "" {
		return &FleetAgent{ID: "signed:" + p.name, Name: p.name, Harness: "shell", Phase: "idle"}
	}
	return nil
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

// chatFlashIn shows where a message found from the HITL box stands: it lights, then settles.
var chatFlashIn = ui.ElementTransition{Duration: 420 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
	Enter: &ui.Motion{Scale: 0.98, Opacity: 0.6}}

var slipIn = ui.ElementTransition{Duration: 260 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
	Enter: &ui.Motion{Y: -8, Opacity: 0}}

// stopAgentsSlips is the Agents stop with slips (owner 12-09: the old crew canvas retires, it
// does not need that much room): the room's head with the resting and the offline as a row of
// small faces beside it — a press shows them all — and under it the live agents' slips, a page
// that scrolls.
func (s *Store) stopAgentsSlips(c *ui.Context, k Ink, full *FleetWorkspace, w, h float64, narrow bool) {
	live, ws := s.slipSplit(full)
	s.roleFacesFrame()
	side, top := 28.0, 22.0
	if narrow {
		side, top = 10, 12
	}
	room := w - s.crewLeft - 2*side
	width := min(room, 1040)
	left := s.crewLeft + side + (room-width)/2
	page := ui.Scroll(c.Key("agents-page")).Absolute().Left(0).Top(f32(s.crewTop)).Size(f32(w), f32(h-s.crewTop)).TrackScroll(&s.slips.scroll)
	// Pulled past its top, the page shows the resting and the offline (owner 12-10).
	if page.PullToRefresh(&s.slips.pull) {
		s.slips.restOpen = true
		s.slips.pull.Refreshing = false
	}
	page.Children(func() {
		ui.Column(c).Width(f32(w)).Padding(f32(top), 0, 96, f32(left)).Gap(12).Children(func() {
			// How many agents, how many at work, how many artifacts — the head's seal and the
			// note/browser split come off (owner 12-10).
			// The resting and the offline at the canvas's top right (owner 12-10: out of the search):
			// a press, or a pull past the page's top, shows them all under it, pushing the slips down.
			arts := full.Counts.Browsers + full.Counts.Notes
			ui.Row(c).Width(f32(width)).AlignItems(ui.Center).Children(func() {
				ui.Text(c, k.caps(fmt.Sprintf("%d agents · %d active · %d artifacts", len(full.Agents), len(live), arts))).
					Font(k.mono()).FontSize(10.5).LetterSpacing(k.track(1.2)).TextColor(k.Muted).SingleLine().Shrink(1)
				ui.Spacer(c)
				s.slipRestRow(c, k, ws.Agents, narrow)
			})
			if s.slips.restOpen && len(ws.Agents) > 0 {
				s.slipRestPanel(c, k, ws.Agents, f32(width))
			}
			if len(live) == 0 {
				ui.Text(c, "No one is working, waiting on you, or holding a reply.").FontSize(13).TextColor(k.Muted)
			}
			ui.Column(c).Width(f32(width)).Gap(8).Children(func() {
				for _, a := range live {
					s.slip(c, k, full, a, f32(width), narrow)
				}
			})
		})
	})
	// The ages on the slips move on.
	c.After(30 * time.Second)
}

// slipRestHere is the open workspace's resting and offline agents while its Agents page shows slips.
func (s *Store) slipRestHere() []FleetAgent {
	if s.stop != StopAgents || !s.slipsOn() || s.full != "" {
		return nil
	}
	ws := s.openWorkspace()
	if ws == nil {
		return nil
	}
	_, rest := s.slipSplit(ws)
	return rest.Agents
}

// slipRestWord is how many rest and how many are offline: "0 resting · 28 offline".
func slipRestWord(rest []FleetAgent) string {
	off := 0
	for _, a := range rest {
		if a.Phase == "offline" {
			off++
		}
	}
	return fmt.Sprintf("%d resting · %d offline", len(rest)-off, off)
}

// slipRestFaces is the first few of them, small.
func (s *Store) slipRestFaces(c *ui.Context, k Ink, rest []FleetAgent, d float32, most int) {
	ui.Row(c).Gap(1).Children(func() {
		for i, a := range rest {
			if i >= most {
				break
			}
			st := s.statusOf(a)
			f := ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
				s.inkFace(c, FaceOf(a.ID, a.Harness, st, a.Orch, weightFor(d)), d, st)
			})
			if a.Phase == "offline" {
				f.Opacity(0.55)
			}
		}
	})
}

// slipRestRow is the resting and the offline beside the room's head: their first faces, small,
// and how many; a press shows them all (slipRestPanel).
func (s *Store) slipRestRow(c *ui.Context, k Ink, rest []FleetAgent, narrow bool) {
	if len(rest) == 0 {
		return
	}
	word, shown, most := slipRestWord(rest), slipRestWord(rest), 8
	if narrow {
		shown, most = fmt.Sprint(len(rest)), 3 // a phone's line has room for a few faces and how many
	}
	caret := "▾"
	if s.slips.restOpen {
		caret = "▴"
	}
	ui.Row(c.Key("slip-rest")).Gap(8).AlignItems(ui.Center).Padding(3, 10, 3, 4).Radius(k.R(999)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Label(word + ", show them").OnClick(func() { s.slips.restOpen = !s.slips.restOpen }).Children(func() {
		ui.Row(c).Gap(2).Children(func() {
			for i, a := range rest {
				if i >= most {
					break
				}
				d := float32(22)
				st := s.statusOf(a)
				f := ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
					s.inkFace(c, FaceOf(a.ID, a.Harness, st, a.Orch, weightFor(d)), d, st)
				})
				if a.Phase == "offline" {
					f.Opacity(0.5)
				}
			}
		})
		ui.Text(c, shown+" "+caret).Font(k.mono()).FontSize(11).TextColor(k.InkSoft).NoWrap()
	})
}

// slipRestPanel is every resting and offline agent, small, a press on one opening its slip (a
// second, its full view), as a face in the crew did.
func (s *Store) slipRestPanel(c *ui.Context, k Ink, rest []FleetAgent, width float32) {
	ui.Row(c).Width(width).Wrap().Gap(4).Padding(8).Radius(k.R(14)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		for _, a := range rest {
			st := s.statusOf(a)
			word, _ := s.shownWord(a.ID, st, StatusWord(st))
			cell := ui.Column(c).Width(88).Padding(6, 2).Gap(4).AlignItems(ui.Center).Radius(k.R(10))
			if a.Phase == "offline" {
				cell = cell.Opacity(0.55)
			}
			id := a.ID
			el := cell.Children(func() {
				d := float32(36)
				ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
					s.inkFace(c, FaceOf(a.ID, a.Harness, st, a.Orch, weightFor(d)), d, st)
				})
				ui.Text(c, a.Name).Font(k.face()).FontSize(11.5).FontWeight(500).TextColor(k.Ink).SingleLine().MaxWidth(84)
			}).Key("slip-rest-" + a.ID).Label(a.Name + ", " + word).OnClick(func() { s.slipFacePress(id) })
			if s.agentTakesDrops(el, a.ID, a.Name) {
				el.Border(2, k.Gold)
			}
			s.cardMenuPress(el, a.ID)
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
	// As small as a sender's face, no big rounds (owner 12-09): a 32 face in a 42 round end.
	end := float32(42)
	if narrow {
		end = 38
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
	if s.slips.jump == a.ID {
		row.ScrollIntoView()
		s.slips.jump = ""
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
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Padding(6, 6, 7, 2).Gap(2).Children(func() {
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
// It gives back the state word, so a caller can make it pressable.
func (s *Store) slipHead(c *ui.Context, k Ink, a FleetAgent, word string, col ui.Color, weight int, turn TurnView) ui.Element {
	var said ui.Element
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, a.Name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1)
		if role, dashed := s.slipRole(a.ID); role != "" {
			b := ui.Row(c).Padding(0, 6).Radius(k.R(999)).Background(k.Paper).Border(1, k.SealText)
			if dashed {
				b.BorderStyle(ui.BorderDashed)
			}
			b.Children(func() {
				ui.Text(c, k.caps(role)).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(0.8)).TextColor(k.SealText).NoWrap()
			})
		}
		said = ui.Text(c, word).Font(k.mono()).FontSize(11).FontWeight(weight).TextColor(col).NoWrap()
		if ago := slipAgo(s.slipSince(a)); ago != "" {
			ui.Text(c, ago).Font(k.mono()).FontSize(11).TextColor(k.Muted).NoWrap()
		}
		if s.slips.open == a.ID {
			// The card's ✓ and – (owner 12-05: read, later), as the bar's card has them.
			ui.Row(c).Gap(m17ButtonGap).Children(func() { s.m17HitlButtons(c, k, m17LocalReason(a), m17WaitX) })
		}
	})
	return said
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
		at = fmt.Sprint(act.TurnCount, act.Phase, s.slipSince(a))
	}
	if src, ok := s.src.(source.Turns); ok && h.at != at {
		h.at = at
		id := a.ID
		cardCall(s, func(ctx context.Context) ([]source.TurnRecord, error) { return src.ListTurns(ctx, id) }, func(list []source.TurnRecord, err error) {
			if err == nil && h.at == at {
				h.records = list
			}
		})
	}
	return h.records
}

// A file-backed tail can still be open. A scrape enters the ledger after it ends.
func turnRecordOpen(r source.TurnRecord) bool {
	return r.UUID != "" && !r.Final
}

// realPrompt is a prompt a person or an agent sent: not a background task's notice, nor the
// summary a harness writes in when it carries a session on past its context.
func realPrompt(p string) bool {
	t := strings.TrimSpace(p)
	return t != "" && !isHarnessNotice(&p) && !strings.HasPrefix(t, "This session is being continued from a previous conversation")
}

// slipRound is the slip's round: every prompt the agent was sent since it last answered one —
// whoever sent it, appended or not; a background notice starts a turn but is no one's prompt, and
// its turn's reply does not end the round — and, once it is done, the newest reply. With nothing
// asked since, it is the round just answered. The ledger (turn:list) gives the answered turns; the
// prompts heard live add those it has not recorded yet.
func (s *Store) slipRound(a FleetAgent, status string, turn TurnView) ([]roundPrompt, string) {
	return s.slipRoundFrom(a, status, turn, s.slipTurns(a))
}

func (s *Store) slipRoundFrom(a FleetAgent, status string, turn TurnView, recs []source.TurnRecord) ([]roundPrompt, string) {
	answered := func(r source.TurnRecord) bool { return realPrompt(r.Prompt) && strings.TrimSpace(r.Reply) != "" }
	// end: the last answered turn; start: where its round began (after the one answered before it).
	end := -1
	for i := len(recs) - 1; i >= 0; i-- {
		if answered(recs[i]) && (i < len(recs)-1 || !turnRecordOpen(recs[i])) {
			end = i
			break
		}
	}
	collect := func(from, to int) []roundPrompt {
		var out []roundPrompt
		for _, r := range recs[max(0, from):max(0, to)] {
			if realPrompt(r.Prompt) {
				out = append(out, roundPrompt{text: strings.TrimSpace(r.Prompt), at: r.StartedAt})
			}
		}
		return out
	}
	first := end + 1
	if act := s.activityOf(a); act != nil && act.TurnStartedAt != nil {
		// A recorded turn that ended before the current turn started cannot
		// supply the current prompt, even when it ended without a reply.
		for first < len(recs) && recs[first].EndedAt > 0 && recs[first].EndedAt < *act.TurnStartedAt {
			first++
		}
	}
	out := collect(first, len(recs))
	cut := 0.0
	if end >= 0 {
		cut = recs[end].EndedAt
	}
	// The prompts heard live carry the round as it was sent: the one that woke the agent from
	// idle and every one appended while it works (owner 12-11: 一轮工作没结束时从 idle 的原始
	// prompt 开始计，working 中追加的 prompt 追加到会话记录). They reset when a reply ends the
	// round, so nothing of an answered or interrupted round survives in them. A ledger prompt
	// heard live is that same prompt, taken once from the live words.
	var heard []roundPrompt
	heardText := map[string]bool{}
	if h := s.slips.heard[a.ID]; h != nil {
		for _, p := range h.prompts {
			if p.at >= cut {
				heard = append(heard, p)
				heardText[strings.TrimSpace(p.text)] = true
			}
		}
	}
	kept := out[:0]
	for _, p := range out {
		if heardText[strings.TrimSpace(p.text)] {
			continue
		}
		kept = append(kept, p)
	}
	out = append(kept, heard...)
	busy := status == "working" || status == "waiting"
	replyFrom := end + 1
	if len(out) == 0 && end >= 0 {
		// Nothing asked since: the round just answered.
		start := 0
		for i := end - 1; i >= 0; i-- {
			if answered(recs[i]) {
				start = i + 1
				break
			}
		}
		out, replyFrom = collect(start, end+1), end
	}
	if len(out) == 0 {
		switch {
		case turn.Ask != nil && realPrompt(*turn.Ask):
			out = append(out, roundPrompt{text: strings.TrimSpace(*turn.Ask)})
		case a.Task != nil && realPrompt(*a.Task):
			out = append(out, roundPrompt{text: strings.TrimSpace(*a.Task)})
		}
	}
	var round []roundPrompt
	for _, p := range out {
		p = s.slipPrompt(a, p)
		if p.text == "" {
			continue
		}
		// The same words sent again while the round works are a prompt of their own.
		round = append(round, p)
	}
	sort.SliceStable(round, func(i, j int) bool { return round[i].at < round[j].at })
	if len(round) > slipRoundMax {
		round = round[len(round)-slipRoundMax:]
	}
	if busy {
		return round, ""
	}
	for i := len(recs) - 1; i >= max(replyFrom, 0); i-- {
		if r := strings.TrimSpace(recs[i].Reply); r != "" {
			return round, plainText(r)
		}
	}
	return round, plainText(slipSaid(a, turn))
}

// slipPrompt is one prompt as the slip draws it: its signature stripped and its sender resolved.
// Signed by its sender (cookrew ask, recruit): that is who sent it, restart or not; otherwise the
// agent that asked at that moment, or the card that recruited it.
func (s *Store) slipPrompt(a FleetAgent, p roundPrompt) roundPrompt {
	signer, text := splitSender(p.text)
	p.text = strings.TrimSpace(text)
	if signer != "" {
		if ws := s.openWorkspace(); ws != nil {
			for _, x := range ws.Agents {
				if x.Name == signer {
					p.from = x.ID
				}
			}
		}
		if p.from == "" {
			p.name = signer
		}
		return p
	}
	p.from = s.askerAt(a.ID, p.at)
	if p.from == "" {
		p.from = s.recruiterOf(a.ID, p.text)
	}
	return p
}

var mdHead = regexp.MustCompile(`(?m)^#{1,6}\s+`)

// plainText is a reply without its markdown marks (QA 12-09: replies showed raw **bold**).
func plainText(s string) string {
	s = strings.NewReplacer("**", "", "__", "", "`", "").Replace(s)
	return mdHead.ReplaceAllString(s, "")
}

// slipRoundMax is how many of a round's prompts a slip keeps (the newest).
const slipRoundMax = 12

// slipPromptLine is one prompt of a closed slip: who sent it, and its words on one line.
func (s *Store) slipPromptLine(c *ui.Context, k Ink, ws *FleetWorkspace, p roundPrompt) {
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		s.slipSenderMark(c, k, senderAgent(ws, p), 18)
		ui.Text(c, strings.Join(strings.Fields(p.text), " ")).FontSize(13.5).TextColor(k.Ink).SingleLine().Shrink(1)
	})
}

// slipLines is a closed slip's words: "[sender]: prompt", then what it does, asks or said.
func (s *Store) slipLines(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView) {
	prompts, said := s.slipRound(a, status, turn)
	if n := len(prompts); n > 3 {
		ui.Text(c, fmt.Sprintf("+%d earlier", n-3)).Font(k.mono()).FontSize(10.5).TextColor(k.Muted).NoWrap()
		prompts = prompts[n-3:]
	}
	for _, p := range prompts {
		s.slipPromptLine(c, k, ws, p)
	}
	switch status {
	case "working":
		if n := len(turn.Tools); n > 0 {
			ui.Text(c, "›_ "+turn.Tools[n-1]).Font(k.mono()).FontSize(12).TextColor(k.InkSoft).SingleLine()
		} else if turn.Latest != nil && turn.Latest.Text != "" {
			ui.Text(c, turn.Latest.Text).Font(k.mono()).FontSize(12).TextColor(k.InkSoft).SingleLine()
		}
	case "waiting":
		if v := s.m17BarWait(a); v != nil && v.choice != nil {
			ui.Text(c, strings.Join(strings.Fields(v.choice.Question), " ")+fmt.Sprintf("  · %d choices", realChoices(v.choice))).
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
			ui.Text(c, "You:").Font(k.mono()).FontSize(12.5).FontWeight(600).TextColor(k.SealText).NoWrap()
			return
		}
		ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
			s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
		})
		ui.Text(c, from.Name+":").Font(k.mono()).FontSize(12.5).FontWeight(600).TextColor(k.Ink).NoWrap()
	})
}

// slipOpenBody is an open slip: the latest turn as a conversation — the sender's prompt on the
// right, the agent's work, question or reply under it on the left, what is queued after it —
// then its pages and its reply box.
func (s *Store) slipOpenBody(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView, room float32, narrow bool) {
	bubbleW := room * 0.82
	prompts, said := s.slipRound(a, status, turn)
	more := s.slips.more[a.ID]
	ui.Column(c).Gap(8).Padding(6, 0, 4, 0).Children(func() {
		// Card-sized until "more" (owner 12-10): the latest prompt, the earlier ones counted.
		if n := len(prompts); !more && n > 1 {
			ui.Text(c, fmt.Sprintf("+%d earlier", n-1)).Font(k.mono()).FontSize(10.5).TextColor(k.Muted).AlignSelf(ui.End)
			prompts = prompts[n-1:]
		}
		for _, p := range prompts {
			s.slipAsked(c, k, senderAgent(ws, p), p.text, bubbleW, false)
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
				body = func() { ui.Text(c, line).Font(k.mono()).FontSize(12).TextColor(k.InkSoft).SingleLine() }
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
				lines := 4
				if more {
					lines = 40
				}
				body = func() { ui.Text(c, said).FontSize(13.5).TextColor(k.Ink).Wrap().MaxLines(lines) }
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
	ui.Row(c).Gap(16).Children(func() {
		word := "more"
		if s.slips.more[a.ID] {
			word = "less"
		}
		ui.Box(c).Padding(2, 0).Label(word).OnClick(func() {
			if s.slips.more == nil {
				s.slips.more = map[string]bool{}
			}
			s.slips.more[a.ID] = !s.slips.more[a.ID]
		}).Children(func() {
			ui.Text(c, k.caps(word)).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.54)).TextColor(k.SealText).NoWrap()
		})
		ui.Box(c).Padding(2, 0).Label("full view").OnClick(func() { s.openFull(a.ID) }).Children(func() {
			ui.Text(c, k.caps("full view ↗")).Font(k.mono()).FontSize(9).LetterSpacing(k.track(0.54)).TextColor(k.Muted).NoWrap()
		})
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
				ui.Text(c, glyph).Font(k.mono()).FontSize(12).TextColor(k.Ink).Padding(0, 6).Label(label).OnClick(func() {
					s.answerMenu(a.ID, ch, map[string]any{"kind": "step", "dir": dir}, nil)
					delete(s.pr.answers, a.ID)
				})
			}
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				step("‹", "Previous question", -1)
				ui.Text(c, itoa(ch.Steps.Done)+" of "+itoa(ch.Steps.Total)+" answered").Font(k.mono()).FontSize(10).TextColor(k.InkSoft)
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
				r.OnClick(func() {
					if _, ok := choiceKeys(v.choice, index); ok {
						s.answerRow(a.ID, v, index, "")
					}
				})
			}
		})
		if s.pr.failed != "" {
			ui.Text(c, s.pr.failed).Font(k.mono()).FontSize(10).TextColor(k.Wait).Wrap()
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
			ui.Text(c, name).Font(k.mono()).FontSize(10.5).TextColor(k.Muted).NoWrap()
			ui.Row(c).MaxWidth(maxW).Gap(6).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
				if queued {
					ui.Text(c, k.caps("QUEUED")).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(0.8)).TextColor(k.Muted).NoWrap()
				}
				ui.Text(c, text).FontSize(13.5).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1)
			})
		})
		s.slipFace(c, k, from, 24)
	})
}

// slipFace is the face beside a prompt: the owner's Y, or the asking agent's.
func (s *Store) slipFace(c *ui.Context, k Ink, from *FleetAgent, d float32) {
	ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if from == nil {
			ui.Text(c, k.caps("Y")).Font(k.mono()).FontSize(11).FontWeight(700).TextColor(k.OnSeal)
			return
		}
		s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
	})
}

// slipKnob is the slip's round right end: how long it works, that it needs the owner, the
// reply to read; on an open slip what closes it (✓ reads a done one).
func (s *Store) slipKnob(c *ui.Context, k Ink, a FleetAgent, status string, open bool, end float32, turn TurnView) {
	d := end - 12
	glyph, color, size, label := "", k.InkSoft, float32(10), ""
	switch {
	case open && status == "done":
		glyph, color, size, label = "✓", k.Moss, 14, "Read, and let it rest"
	case open:
		glyph, color, size, label = "×", k.InkSoft, 14, "Close"
	case status == "waiting":
		glyph, color, size, label = "!", k.Wait, 15, a.Name+" needs you"
	case status == "done" || status == "failed":
		glyph, color, size, label = "✓", k.Moss, 13, "Read "+a.Name+"'s reply"
	default:
		glyph, label = slipAgo(s.slipSince(a)), a.Name+" is working"
		if glyph == "" {
			glyph, size = "…", 12
		}
	}
	knob := ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).InsetShadow(0, 0, 0, 1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Key("slip-knob-" + a.ID).Label(label).Children(func() {
		ui.Text(c, glyph).Font(k.mono()).FontSize(size).FontWeight(600).TextColor(color).NoWrap()
	})
	switch {
	case open:
		knob.OnClick(s.slipClose)
	case status == "done" || status == "failed" || status == "waiting":
		knob.OnClick(func() { s.slipFacePress(a.ID) })
	}
}

// realChoices is how many answers a menu offers, not counting the harness's own rows for typing
// or talking instead (QA 12-09: "5 choices" for 3).
func realChoices(ch *WaitChoice) int {
	n := 0
	for _, o := range ch.Options {
		switch strings.TrimSpace(strings.TrimSuffix(o.Label, ".")) {
		case "Type something", "Chat about this":
		default:
			n++
		}
	}
	return n
}
