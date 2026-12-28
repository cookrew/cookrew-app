package app

import (
	"encoding/json"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The Agents page's rounds and its agents, shared by the bench and the feed (owner 12-09, L65;
// demo rounds outputs/agents-reply-strips/demo12.html): an agent's turn from the prompt that woke
// it to the reply that answered it, who sent each prompt ("You:", or the agent that asked it with
// cookrew ask), and whether the reply is still unread.

// crewSlips is the Agents page's state on the Store.
type crewSlips struct {
	// read is the offline agents whose reply was read here: their dead terminal never reports it.
	read map[string]bool
	// jump is the message to bring into sight on the next frame, flash the one to light (a press in the HITL box).
	jump, flash string
	// asks is who asked each agent lately (cable:signal ask; to → marks, newest last).
	asks map[string][]askMark
	// heard is the prompts each agent was sent since its reply was last read, as they came.
	heard map[string]*slipHeard
	// hist is the end of each slip's ledger, read again when its turn moves on (slip_tail.go).
	hist map[string]*slipHist
	// again is whose page is asked for again, of those that did not come (slip_again.go).
	again slipAgain
	// view is the blocks on the screen, whose first pages go first (slip_view.go).
	view slipView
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
	// ahead is the time of a prompt drawn before the machine reported it (ahead_turn.go); the
	// machine's own prompt takes its place.
	ahead float64
}

// roundPrompt is one prompt of a round: what was sent, when (epoch ms), and the asking agent ("" the
// owner); name is a signed sender not in this room.
type roundPrompt struct {
	part int // 1-based position within a shared prompt, zero for a single message
	text string
	at   float64
	from string
	name string
	// who is the person who said it, a room's user id ("" when not known: the viewer's own at home).
	who string
	// cut: text is only the start of a turn's prompt (prompt_cut.go), raw as its page brought it.
	cut  *source.TextCut
	raw  string
	turn int
}

// recordPrompt is a recorded turn's prompt.
func recordPrompt(r source.TurnRecord) roundPrompt {
	p := roundPrompt{text: strings.TrimSpace(r.Prompt), at: r.StartedAt}
	if r.PromptCut != nil {
		p.cut, p.raw, p.turn = r.PromptCut, r.Prompt, r.Index
	}
	return p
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
	if h.ahead != 0 {
		h.prompts = slices.DeleteFunc(h.prompts, func(p roundPrompt) bool { return p.at == h.ahead })
		h.ahead = 0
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
	return s.slipUnreadOffline(a)
}

// slipUnreadOffline is an agent gone offline before its last reply was read (owner 12-09: "the
// person has not read it, and it went off to sleep"): the feed's offline beats its unread, so the
// terminal's last report or its ledger says so. Resting is read (the board's done); only offline asks.
func (s *Store) slipUnreadOffline(a FleetAgent) bool {
	if a.Phase != "offline" || s.slips.read[a.ID] {
		return false
	}
	// The ledger says whether its last reply was read; the dead terminal's last report cannot
	// learn it (owner 12-09: Alma x Poteto's read would not close). Its machine says so of every
	// agent at rest (slip_told.go); of one it does not, the newest reply is all that is asked
	// (slip_tail.go).
	switch s.slipTold(a) {
	case slipToldUnread:
		return true
	case slipToldRead:
		return false
	case slipUntold:
		recs := s.slipLastTurns(a)
		for i := len(recs) - 1; i >= 0; i-- {
			if slipReplied(recs[i]) {
				return !s.turnSeen(a, recs[i])
			}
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

// slipJump goes to an agent on the Agents page and brings it into sight.
func (s *Store) slipJump(id string) {
	if s.stop != StopAgents || s.full != "" {
		s.openFull("")
		s.goStop(StopAgents)
	}
	s.slips.jump = id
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
func (s *Store) recruiterOf(id string, p roundPrompt) string {
	n := s.cardNode(id)
	if n == nil || n.RecruitedBy == nil || *n.RecruitedBy == "" || n.Brief == "" {
		return ""
	}
	brief, words := strings.Join(strings.Fields(n.Brief), " "), strings.Join(strings.Fields(p.text), " ")
	if brief != words && (p.cut == nil || !strings.HasPrefix(brief, words)) {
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

var slipIn = ui.ElementTransition{Duration: 260 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
	Enter: &ui.Motion{Y: -8, Opacity: 0}}

// slipHead is the first line of an agent's message: its name, its role, its state (word; "" on a
// message that is not its last) and when it was said. What it runs is told where it is changed, in
// its full view. It gives back the state word, so a caller can make it pressable.
func (s *Store) slipHead(c *ui.Context, k Ink, a FleetAgent, word string, col ui.Color, weight int, at float64) ui.Element {
	var said ui.Element
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		name := ui.Text(c, a.Name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1)
		if k.sorbet != nil {
			name.Font(sorbetHeavy).FontWeight(800).FontSize(sorbetTitle)
		}
		if role, dashed := s.slipRole(a.ID); role != "" {
			b := ui.Row(c).Padding(0, 6).Radius(k.R(999)).Background(k.Paper).Border(1, k.SealText)
			if dashed {
				b.BorderStyle(ui.BorderDashed)
			}
			b.Children(func() {
				ui.Text(c, Caps(role)).Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.SealText).NoWrap()
			})
		}
		if word != "" {
			said = ui.Text(c, word).Font(k.metaFace()).FontSize(11).FontWeight(weight).TextColor(col).NoWrap()
			if k.sorbet != nil {
				said.FontSize(12).FontWeight(700).Padding(1, 7).Radius(k.R(10)).Background(k.Paper2).TextColor(k.Ink)
				if word == "needs you" {
					said.Background(k.sorbet.butterA).TextColor(k.sorbet.black)
				}
			}
		}
		if at := chatWhen(at); at != "" {
			chatTimeText(c, k, at) // when it was said (chat_times.go)
		}
		// A room member's agent says whose it is (member_make.go).
		if by := madeByWords(a); by != "" {
			ui.Text(c, by).Font(k.metaFace()).FontSize(11).TextColor(k.SealText).SingleLine().Shrink(1)
		}
	})
	return said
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
				out = append(out, recordPrompt(r))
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
		for _, p := range s.loosePrompts(a, p) {
			if p.text == "" {
				continue
			}
			// The same words sent again while the round works are a prompt of their own.
			round = append(round, p)
		}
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
		p.from = s.recruiterOf(a.ID, p)
	}
	return p
}

var mdHead = regexp.MustCompile(`(?m)^#{1,6}\s+`)

var mdMarks = strings.NewReplacer("**", "", "__", "", "`", "")

// plainMemoFrom is how long a text is before what it reads as is kept: the feed asks for every
// unread reply's words each frame (chat_timeline.go), and a long reply's cost a pan its frames.
const plainMemoFrom = 256

var plainMemo struct {
	mu    sync.Mutex
	plain map[string]string
	held  int
}

// plainText is a reply without its markdown marks (QA 12-09: replies showed raw **bold**), once
// for the same long words.
func plainText(s string) string {
	if len(s) < plainMemoFrom {
		return mdHead.ReplaceAllString(mdMarks.Replace(s), "")
	}
	plainMemo.mu.Lock()
	defer plainMemo.mu.Unlock()
	if out, ok := plainMemo.plain[s]; ok {
		return out
	}
	out := mdHead.ReplaceAllString(mdMarks.Replace(s), "")
	if plainMemo.plain == nil || plainMemo.held+len(s) > parsedMost {
		plainMemo.plain, plainMemo.held = map[string]string{}, 0
	}
	plainMemo.plain[s] = out
	plainMemo.held += len(s)
	return out
}

// slipRoundMax is how many of a round's prompts a slip keeps (the newest).
const slipRoundMax = 12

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

func (s *Store) slipFace(c *ui.Context, k Ink, from *FleetAgent, d float32) {
	ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		if from == nil {
			ui.Text(c, "Y").Font(Mono).FontSize(11).FontWeight(700).TextColor(k.OnSeal)
			return
		}
		s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
	})
}
