package app

import (
	"fmt"
	"hash/fnv"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE FEED IS A TIMELINE (owner 12-28: 「正在工作的对话框在其作用的prompt下显示一行正在处理的内容并实时
// 更新，其余正式回复内容按IM时间顺序正常排序」). What an agent's block held is laid out as an IM lays
// out a group chat: every prompt and every finished reply is a message of its own, standing where
// it was said, whoever's it is. An agent at work says what it is on in one line under the prompt
// it works on, and the line changes as the work does; its reply comes at the feed's end when it is
// written. What the feed holds is what the blocks held: Got it still clears an agent's replies.

type feedKind int

const (
	feedPrompt  feedKind = iota // a prompt, on the right; under it the line of the turn in hand
	feedReply                   // a finished reply, on the left
	feedState                   // an agent with no words of its own to stand by: what it asks, or what it is on
	feedCleared                 // a Got it waiting out its Undo
)

// feedItem is one message of the feed.
type feedItem struct {
	a    FleetAgent
	kind feedKind
	at   float64 // when it was said (epoch ms): its place in the feed
	key  string  // its own, for the height it was last built at

	prompt roundPrompt
	queued bool
	reply  chatReply
	i, n   int // the reply's place among its agent's unread

	live  bool // the turn in hand works on this prompt: its line stands under it
	tail  bool // the agent's last message: where a jump, a flash and swallowed words land
	acts  bool // the agent's last message on the left: its artifacts and its acts
	quiet bool // its state and acts are the line's, under its prompt
}

// chatFeedItems is the feed: every feed agent's messages, in the order they were said.
func (s *Store) chatFeedItems(lanes chatStations) []feedItem {
	var all []feedItem
	for _, a := range lanes.feed {
		all = append(all, s.chatAgentItems(a)...)
	}
	slices.SortStableFunc(all, func(x, y feedItem) int { return compareChatTime(x.at, y.at) })
	return all
}

// chatAgentItems are one agent's messages, oldest first: its unread replies each after the
// prompts that asked for it, then the prompts of the turn in hand.
func (s *Store) chatAgentItems(a FleetAgent) []feedItem {
	if s.chatClearPending(a.ID) {
		return []feedItem{{a: a, kind: feedCleared, at: s.chatAt(a), key: "cleared/" + a.ID, tail: true}}
	}
	status, _ := s.chatBlockStatus(a)
	turn := TurnViewOf(s.activityOf(a))
	replies := s.chatReplies(a, turn)
	var items []feedItem
	said := func(p roundPrompt, queued bool) {
		it := feedItem{a: a, kind: feedPrompt, at: p.at, prompt: p, queued: queued}
		it.key = fmt.Sprintf("%s/p%t/%d/%.0f/%x", a.ID, queued, p.part, p.at, wordsSum(promptKeyWords(p.text)))
		items = append(items, it)
	}
	for i, r := range replies {
		for _, p := range r.prompts {
			said(p, false)
		}
		items = append(items, feedItem{a: a, kind: feedReply, at: r.at, reply: r, i: i, n: len(replies),
			key: fmt.Sprintf("%s/r/%d/%.0f/%x", a.ID, r.turn, r.at, wordsSum(r.text))})
	}
	live := -1
	for _, p := range s.chatCurrentPrompts(a, status, turn, replies) {
		said(p, false)
		live = len(items) - 1
	}
	if q := turn.PendingInput; q != nil && strings.TrimSpace(*q) != "" {
		for _, p := range s.loosePrompts(a, roundPrompt{text: strings.TrimSpace(*q)}) {
			said(p, true)
			items[len(items)-1].at = nowMs() // typed just now, and not taken yet
		}
	}
	working := status == "working"
	under := working && live >= 0
	if under {
		items[live].live = true
	}
	// An agent with nothing of its own on the left still stands in the feed: what it asks, what
	// it is on with no prompt in sight, or a turn that ended with no reply and can be tried again.
	left := slices.ContainsFunc(items, func(it feedItem) bool { return it.kind == feedReply })
	if status == "waiting" || !under && (working || !left) {
		items = append(items, feedItem{a: a, kind: feedState, at: s.chatAt(a), key: a.ID + "/state"})
	}
	// Each stands where it was said. One whose time is not known stands with what follows it,
	// and none stands before what its agent said ahead of it.
	next := s.chatAt(a)
	for i := len(items) - 1; i >= 0; i-- {
		if items[i].at <= 0 {
			items[i].at = next
		} else {
			next = items[i].at
		}
	}
	for i := 1; i < len(items); i++ {
		items[i].at = max(items[i].at, items[i-1].at)
	}
	items[len(items)-1].tail = true
	for i := len(items) - 1; i >= 0; i-- {
		if items[i].kind != feedPrompt {
			items[i].acts, items[i].quiet = true, under
			break
		}
	}
	return items
}

// wordsSum tells one message's words from another's of the same agent and time: their length,
// their start and their end are enough, and a long reply is not read whole every frame.
func wordsSum(words string) uint32 {
	h := fnv.New32a()
	fmt.Fprint(h, len(words))
	h.Write([]byte(words[:min(len(words), 96)]))
	h.Write([]byte(words[max(0, len(words)-32):]))
	return h.Sum32()
}

// chatLiveWords is what a working agent is on, in one line: what it last said of its work, the
// tool it is in, and what it waits on. It is never empty, so nothing under it moves as they come and go.
func (s *Store) chatLiveWords(a FleetAgent, turn TurnView) string {
	var parts []string
	if turn.Latest != nil && turn.Latest.Tone == "working" {
		if t := oneLine(turn.Latest.Text); t != "" && t != "Working…" {
			parts = append(parts, t)
		}
	}
	if n := len(turn.Tools); n > 0 {
		parts = append(parts, oneLine(turn.Tools[n-1]))
	}
	if w, _ := s.chatWatchWords(a); w != "" {
		parts = append(parts, w)
		if what := s.chatWatchingWhat(a); what != "" {
			parts = append(parts, what)
		}
	}
	if len(parts) == 0 {
		return "Working…"
	}
	return strings.Join(parts, " · ")
}

// chatLiveLine is the one line under the prompt an agent works on: its face, its name, what it
// is on now, and Stop. A press on it opens the agent, or what it watches when it watches.
func (s *Store) chatLiveLine(c *ui.Context, k Ink, a FleetAgent, turn TurnView, width float32) {
	status, watching := s.chatBlockStatus(a)
	words := s.chatLiveWords(a, turn)
	open := func() { s.chatPick(a, true) }
	var name, what ui.Element
	line := ui.Row(c.Key("chat-live-" + a.ID)).Width(width).Gap(7).AlignItems(ui.Center)
	if s.gulp.id == a.ID {
		if b := line.Bounds(); b.W > 0 && b.H > 0 {
			s.gulp.row = b
		}
	}
	line.Children(func() {
		s.chatFace(c, k, a, s.chatFaceStatus(a, status, watching), 24, func() { s.chatFull(a) })
		name = ui.Text(c, a.Name).Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(0).MaxWidth(width * 0.4)
		if k.sorbet != nil {
			name.Font(sorbetHeavy).FontWeight(800).FontSize(14)
		}
		what = ui.Row(c.Key("chat-working-" + a.ID)).Grow(1).Shrink(1).MinWidth(0).AlignItems(ui.Center).Children(func() {
			ui.Text(c, words).Font(k.face()).FontSize(13).TextColor(k.InkSoft).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		})
		if len(s.monsOf(a.ID)) == 0 {
			// Watching, its name and its words open what it watches instead (chatWatchPanel).
			tapFeel(what.Label(a.Name+" is working: "+words).OnClick(open), k.Ink, k.R(6))
		}
		s.stopButton(c, k, a)
	})
	s.chatWatchPanel(c, k, a, width, name, what)
	s.chatActLine(c, k, a, width) // who answered or stopped it, in a sandbox (room_turn_acts.go)
}

// chatFeedItem draws one message of the feed, width wide.
func (s *Store) chatFeedItem(c *ui.Context, k Ink, ws *FleetWorkspace, it feedItem, arts stationArtifacts, width float32) ui.Element {
	a := it.a
	if s.chatShown == nil {
		s.chatShown = map[string]bool{}
	}
	s.chatShown[a.ID] = true
	if it.kind == feedCleared {
		return s.chatClearedLine(c, k, a, width)
	}
	status, watching := s.chatBlockStatus(a)
	read, reply := chatActions(status, s.chatUnread(a))
	offers := it.acts && !it.quiet
	if offers && shelfTouch(c) && (read || reply) {
		return s.chatSwipeBlock(c, k, a, read, reply, width, func() ui.Element {
			return s.chatFeedRow(c, k, ws, it, arts, width, status, watching, read, reply)
		})
	}
	return s.chatFeedRow(c, k, ws, it, arts, width, status, watching, read, reply)
}

func (s *Store) chatFeedRow(c *ui.Context, k Ink, ws *FleetWorkspace, it feedItem, arts stationArtifacts, width float32, status string, watching, read, reply bool) ui.Element {
	a := it.a
	key := "chat-said-" + it.key
	if it.tail {
		key = "chat-agent-" + a.ID
	}
	row := ui.Row(c.Key(key)).Width(width).AlignItems(ui.Start).Gap(9).Transition(slipIn)
	if it.tail {
		if s.gulp.id == a.ID {
			if b := row.Bounds(); b.W > 0 && b.H > 0 {
				s.gulp.row = b
			}
		}
		if s.slips.jump == a.ID {
			// A message built for the first time has no place yet, and a feed sent to its end this
			// frame does not stand there yet (from there the jump went to the feed's top): the jump
			// waits a frame for both.
			if b := row.Bounds(); b.H > 0 && s.chatScroll.Y <= s.chatScroll.MaxY+1 {
				row.ScrollIntoView()
				s.slips.jump = ""
			} else {
				c.Invalidate()
			}
		}
		if s.slips.flash == a.ID && time.Now().Before(s.chatFlashUntil) {
			row = row.Radius(k.R(10)).InsetShadow(0, 0, 0, 1, k.Seal)
		}
	}
	if k.sorbet != nil {
		row.Padding(3, 0)
	}
	if it.kind == feedPrompt {
		row.Children(func() {
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(6).Children(func() {
				s.chatPromptBubble(c, k, ws, a, it.prompt, width*0.8, it.queued)
				if it.live {
					s.chatLiveLine(c, k, a, TurnViewOf(s.activityOf(a)), width)
				}
			})
		})
		return row
	}
	size := float32(32)
	if k.sorbet != nil {
		size = sorbetAgentFace
	}
	inner := max(1, width-size-9)
	offers := it.acts && !it.quiet
	row.Children(func() {
		s.chatFace(c, k, a, s.chatFaceStatus(a, status, watching), size, func() { s.chatFull(a) })
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(4).Children(func() {
			// Its state is said once, by its last message; while it works, by the line under its prompt.
			word, tone := "", ""
			if offers {
				word, tone = s.shownWord(a.ID, status, agentWord(a, status))
				if watching {
					word, tone = s.chatWatchWords(a)
				}
			}
			col, weight := stateColor(k, status)
			watch := []ui.Element{}
			if head := s.slipHead(c, k, a, word, toneColor(k, tone, col), weight, it.at); word != "" {
				watch = append(watch, head)
			}
			switch it.kind {
			case feedReply:
				s.chatAnswerBubble(c, k, a, it.reply, it.i, it.n, inner, 10)
			case feedState:
				if status == "working" {
					watch = append(watch, ui.Text(c.Key("chat-working-"+a.ID), s.chatLiveWords(a, TurnViewOf(s.activityOf(a)))).
						Font(k.face()).FontSize(13).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0))
				}
				s.chatQuestion(c, k, a, inner)
			}
			if !it.acts {
				return
			}
			if offers {
				s.chatWatchPanel(c, k, a, inner, watch...)
			}
			s.chatAttachments(c, k, arts.byAgent[a.ID], true, inner)
			if offers {
				s.chatActionRow(c, k, a, read, reply)
				s.chatActLine(c, k, a, inner) // who answered or stopped it, in a sandbox (room_turn_acts.go)
			}
		})
	})
	return row
}
