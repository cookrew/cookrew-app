package app

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// agentsChatEnabled is whether the Agents chat page and what hangs off it (the dock, the HITL
// bar's chat words) are on: always, now that it is the only Agents page (owner 12-15).
func (s *Store) agentsChatEnabled() bool { return true }

// The Agents page (owner 12-15: the old crew canvas and its slips are gone).
func (s *Store) agentsChatOn() bool {
	return s.stop == StopAgents && s.full == "" && !s.itemAlone() && s.openWorkspace() != nil
}

type chatStations struct {
	bench, feed, waiting []FleetAgent
	// hitl is the box's faces: the waiting and the unread replies, oldest first.
	hitl []FleetAgent
}

// One roster, one station per ID. A question takes precedence over output;
// even an offline agent with an unread answer is still in the feed.
func (s *Store) chatStations(ws *FleetWorkspace) chatStations {
	live, rest := s.slipSplit(ws)
	var out chatStations
	seen := map[string]bool{}
	put := func(a FleetAgent, lane *[]FleetAgent) {
		if a.ID != "" && !seen[a.ID] {
			seen[a.ID] = true
			*lane = append(*lane, a)
		}
	}
	for _, a := range live {
		switch {
		case a.Phase == "waiting":
			// Its message stays in the timeline while it waits, and it also waits in the HITL box
			// (owner 12-10: the finished and the waiting drop into the box).
			put(a, &out.feed)
			if !slices.ContainsFunc(out.waiting, func(x FleetAgent) bool { return x.ID == a.ID }) {
				out.waiting = append(out.waiting, a)
			}
		case s.chatUnread(a) || a.Phase == "thinking" || s.statusOf(a) == "failed" || s.chatWatching(a):
			put(a, &out.feed)
		default:
			put(a, &out.bench) // read: its message burnt, it rests
		}
	}
	// The finished and the waiting also wait in the HITL box (owner 12-10): the box is the inbox of
	// what came back, a press there finds the message in the feed.
	var hitl []FleetAgent
	seenHitl := map[string]bool{}
	// An agent resting with a reply no one read is in it too: it stands in the feed below, and the
	// capsule's list counts it (p6FaceWants), so the head and the capsule agree (owner 12-18).
	for _, a := range append(slices.Clone(live), rest.Agents...) {
		if s.chatWantsOwner(a) {
			if !seenHitl[a.ID] {
				seenHitl[a.ID] = true
				hitl = append(hitl, a)
			}
		}
	}
	slices.SortStableFunc(hitl, func(a, b FleetAgent) int {
		return compareChatTime(s.chatAt(a), s.chatAt(b))
	})
	out.hitl = hitl
	for _, a := range rest.Agents {
		if s.chatWatching(a) || s.chatUnread(a) {
			// Idle by phase, yet still on the job (monitoring, parked on subagents), or holding a
			// block no one has read: it stays in the timeline.
			put(a, &out.feed)
			continue
		}
		put(a, &out.bench)
	}
	// Status changes are chat updates. Tool/streaming ticks do not reorder cards.
	slices.SortStableFunc(out.feed, func(a, b FleetAgent) int {
		return compareChatTime(s.chatAt(a), s.chatAt(b))
	})
	slices.SortStableFunc(out.bench, func(a, b FleetAgent) int {
		if (a.Phase == "offline") != (b.Phase == "offline") {
			if a.Phase == "offline" {
				return 1
			}
			return -1
		}
		return compareChatTime(s.chatAt(b), s.chatAt(a))
	})
	return out
}

func compareChatTime(a, b float64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func (s *Store) chatAt(a FleetAgent) float64 {
	if at := s.chatReadAt[a.ID]; a.Phase == "replied" && at.phase == s.slipSince(a) {
		return max(at.when, s.slipSince(a))
	}
	if a.PhaseSince != nil && *a.PhaseSince > 0 {
		return *a.PhaseSince
	}
	return s.slipSince(a)
}

// chatWatching is an agent still on the job while its phase reads idle or done: parked on its
// subagents, or watching through a monitor (owner 12-10: 「monitoring状态的agents也要放到群聊里，
// 因为还在工作，只是等待其他任务或其他人把任务完成」).
func (s *Store) chatWatching(a FleetAgent) bool {
	if a.Phase == "thinking" || a.Phase == "waiting" || a.Phase == "replied" {
		return false
	}
	return runningCount(s.subsOf(a.ID)) > 0 || len(s.monsOf(a.ID)) > 0
}

// chatWatchWords is what a watching agent is waiting on, and its tone.
func (s *Store) chatWatchWords(a FleetAgent) (string, string) {
	// The full view's word: subagents, monitors and shells each told (owner 12-10: monitoring和shell).
	mons := s.monsOf(a.ID)
	shells := shellCount(mons)
	return waitingWordOf("idle", runningCount(s.subsOf(a.ID)), len(mons)-shells, shells, "")
}

// chatWantsOwner is whether an agent wants the owner now: a question waits, or a reply it finished
// is unread. An agent at work (thinking, or watching its monitors and subagents) does not, even
// while its last reply stands unread in its block (owner 12-18: 「我感觉把agent状态改错了」 — the head
// said "1 REPLIED" over a working agent). The feed head and the capsule's list both read this.
func (s *Store) chatWantsOwner(a FleetAgent) bool {
	if a.Phase == "waiting" {
		return true
	}
	if a.Phase == "thinking" || s.chatWatching(a) {
		return false
	}
	return s.chatUnread(a)
}

func (s *Store) chatReadCurrent(a FleetAgent) bool {
	at, ok := s.chatReadAt[a.ID]
	if ok && at.phase == s.slipSince(a) && at.since == chatPhaseSince(a) {
		return true
	}
	return s.member != nil && s.memberReadCurrent(a)
}

func (s *Store) chatUnread(a FleetAgent) bool {
	if s.chatReadCurrent(a) {
		return false
	}
	if a.Phase == "replied" {
		// A fresh install has no in-memory acknowledgements. Use the Mac's
		// persisted mark once the reply it describes is in the ledger.
		reply := s.latestChatReply(a)
		return reply == nil || !s.turnSeen(a, *reply)
	}
	if s.slipUnreadOffline(a) {
		return true
	}
	// A block that stood in the timeline stays until its last reply is read: by its machine's word
	// of an agent at rest when that is newer than the tail held (slip_told.go), else by the tail.
	if s.chatShown[a.ID] {
		if s.slipTold(a) == slipToldRead {
			return false
		}
		reply := s.latestChatReply(a)
		return reply != nil && !s.turnSeen(a, *reply)
	}
	return false
}

func (s *Store) latestChatReply(a FleetAgent) *source.TurnRecord {
	records := s.chatRoundRecords(a, s.slipTurns(a))
	for i := len(records) - 1; i >= 0; i-- {
		reply := records[i]
		if strings.TrimSpace(reply.Reply) == "" {
			continue
		}
		if a.Phase == "replied" && s.chatReplySuperseded(a, reply) {
			return nil
		}
		return &reply
	}
	return nil
}

// The previous read must not hide a new reply that has not reached /turns yet.
func (s *Store) chatReplySuperseded(a FleetAgent, reply source.TurnRecord) bool {
	if act := s.activityOf(a); act != nil && act.ReplyStartedAt > 0 {
		return reply.EndedAt > 0 && reply.EndedAt < act.ReplyStartedAt
	}
	// Fleet can arrive before activity. A restarted host can also stamp an old
	// reply with the current phase time, so check the words when it does.
	if a.Reply == nil || chatPhaseSince(a) <= reply.EndedAt {
		return false
	}
	if reply.SeenAt != nil && chatPhaseSince(a) <= *reply.SeenAt {
		return false
	}
	live := strings.TrimSuffix(strings.TrimSpace(plainText(*a.Reply)), "…")
	saved := strings.TrimSpace(plainText(reply.Reply))
	return live != "" && saved != "" && !strings.HasPrefix(saved, live) && !strings.HasPrefix(live, saved)
}

func chatPhaseSince(a FleetAgent) float64 {
	if a.PhaseSince != nil {
		return *a.PhaseSince
	}
	return 0
}

type chatRead struct{ phase, since, when float64 }

// chatHeld is a Mark read whose reply the Mac had not finished when the tap
// landed. The tap shows at once; the exact checkpoint is acknowledged as soon
// as the ledger carries it, so the owner is never asked to try again (owner
// 12-11: no "still syncing"). A reply the Mac never finishes comes back
// unread, without a message.
type chatHeld struct {
	mark     chatRead
	reply    source.TurnRecord
	named    bool
	previous chatRead
	had      bool
	opened   map[chatBubbleKey]bool
	until    time.Time
	tries    int
}

const (
	chatReadHoldFor = 20 * time.Second
	chatReadTryCap  = 4 * time.Second
)

func (s *Store) chatMarkRead(a FleetAgent) {
	if !s.chatUnread(a) {
		return
	}
	// A room member's read is their own: kept on their device, never written to the sandbox.
	if s.member != nil {
		s.memberMarkRead(a)
		return
	}
	book, ok := s.src.(source.HitlBook)
	if !ok || s.ctx == nil {
		return
	}
	mark := chatRead{s.slipSince(a), chatPhaseSince(a), nowMs()}
	reader, exact := s.src.(source.ReplyReader)
	reply := s.latestChatReply(a)
	// The reply leaves the feed NOW: a tap on a phone must not wait for the
	// relay's round trip (owner 12-11: 点一下要等一秒才有反应). A write that
	// fails puts it back, so nothing is shown as read that the Mac did not keep.
	previous, had := s.chatReadAt[a.ID]
	if s.chatReadAt == nil {
		s.chatReadAt = map[string]chatRead{}
	}
	s.chatReadAt[a.ID] = mark
	opened := s.chatBubbleOpen[a.ID]
	delete(s.chatBubbleOpen, a.ID)
	s.update(func() {})
	// An exact read names the finished checkpoint Chat showed. The phone's
	// ledger can lag the reply it displays by a round trip, so a tap that
	// lands early is held and acknowledged when the Mac finishes it.
	if exact && (reply == nil || turnRecordOpen(*reply)) {
		s.chatHoldRead(a.ID, chatHeld{mark: mark, previous: previous, had: had, opened: opened,
			until: time.Now().Add(chatReadHoldFor)})
		if reply != nil {
			held := s.chatHeldReads[a.ID]
			held.reply, held.named = *reply, true
		}
		s.chatReadAgain(a.ID)
		return
	}
	s.chatReadSend(a.ID, book, reader, exact, reply, had, previous, opened)
}

func (s *Store) chatHoldRead(id string, held chatHeld) {
	if s.chatHeldReads == nil {
		s.chatHeldReads = map[string]*chatHeld{}
	}
	s.chatHeldReads[id] = &held
}

// chatReadSend is the write a tap owes the Mac: the exact checkpoint, else
// the older acknowledgement on a Mac that has no exact route.
func (s *Store) chatReadSend(id string, book source.HitlBook, reader source.ReplyReader, exact bool, reply *source.TurnRecord, had bool, previous chatRead, opened map[chatBubbleKey]bool) {
	cardCall(s, func(ctx context.Context) (struct{}, error) {
		if exact && reply != nil {
			err := reader.ReplySeen(ctx, id, *reply)
			if !errors.Is(err, source.ErrReplySeenUnsupported) {
				return struct{}{}, err
			}
		}
		return struct{}{}, book.TurnSeen(ctx, id)
	}, func(_ struct{}, err error) {
		if err != nil {
			if had {
				s.chatReadAt[id] = previous
			} else {
				delete(s.chatReadAt, id)
			}
			if opened != nil {
				s.chatBubbleOpen[id] = opened
			}
			s.promptError("Could not mark the reply read")
			return
		}
		s.chatReadLanded(id)
	})
}

// chatReadLanded: the ledger now has the read. Read it again, and the next
// replies open folded; the bubbles this agent kept open fold with its message.
func (s *Store) chatReadLanded(id string) {
	if h := s.slips.hist[id]; h != nil {
		h.at = "-"
	}
	delete(s.chatBubbleOpen, id)
}

var errChatReplySyncing = errors.New("the machine has not finished the reply")

// chatReadAgain acknowledges a held read once the ledger carries the finished
// checkpoint the tap described, retrying while the Mac finishes the turn.
func (s *Store) chatReadAgain(id string) {
	held := s.chatHeldReads[id]
	if held == nil {
		return
	}
	book, isBook := s.src.(source.HitlBook)
	reader, exact := s.src.(source.ReplyReader)
	if !isBook || !exact || s.ctx == nil {
		s.chatReadGiveUp(id)
		return
	}
	reply, named := held.reply, held.named
	if !named {
		agent, found := s.agentInFleet(id)
		if !found || !s.chatReadPinHolds(agent, held) {
			// A newer turn: the reply the tap described is no longer the one to
			// acknowledge, and its successor must never be marked read in its place.
			s.chatReadGiveUp(id)
			return
		}
		if r := s.latestChatReply(agent); r != nil {
			reply, named = *r, true
		}
	}
	turns, canList := s.src.(source.Turns)
	cardCall(s, func(ctx context.Context) (source.TurnRecord, error) {
		fresh := false
		if !named {
			if !canList {
				return source.TurnRecord{}, errChatReplySyncing
			}
			list, err := turns.ListTurns(ctx, id)
			if err != nil {
				return source.TurnRecord{}, err
			}
			last, ok := chatLastReply(list)
			if !ok {
				return source.TurnRecord{}, errChatReplySyncing
			}
			reply, named, fresh = last, true, true
		}
		// A record the tap named may have finished since the phone saw it; the
		// Mac's refusal is the only truth about its finality, so ask it. A record
		// just read from the ledger can still be open, and waiting is cheaper.
		if fresh && turnRecordOpen(reply) {
			return reply, errChatReplySyncing
		}
		if err := reader.ReplySeen(ctx, id, reply); err != nil {
			if errors.Is(err, source.ErrReplySeenUnsupported) {
				return reply, book.TurnSeen(ctx, id)
			}
			return reply, err
		}
		return reply, nil
	}, func(r source.TurnRecord, err error) {
		if s.chatHeldReads[id] != held {
			return // a newer tap replaced it; this one is no longer the read to keep
		}
		if err == nil {
			delete(s.chatHeldReads, id)
			s.chatReadLanded(id)
			return
		}
		// Keep the checkpoint it found: a retry must not pick a newer reply.
		if !held.named && strings.TrimSpace(r.Reply) != "" {
			held.reply, held.named = r, true
		}
		held.tries++
		if time.Now().After(held.until) {
			s.chatReadGiveUp(id)
			return
		}
		s.chatLater(chatReadBackoff(held.tries), func() { s.chatReadAgain(id) })
	})
}

// chatReadPinHolds: the agent is still on the turn the tap described. Its
// phase may move within the turn (thinking → replied); a new turn may not.
func (s *Store) chatReadPinHolds(a FleetAgent, held *chatHeld) bool {
	return s.slipSince(a) == held.mark.phase || chatPhaseSince(a) == held.mark.since
}

// chatReadGiveUp stops holding a read that never landed and shows the reply
// unread again, without a message: the tap was honest, the Mac just never
// carried the finished checkpoint.
func (s *Store) chatReadGiveUp(id string) {
	held := s.chatHeldReads[id]
	if held == nil {
		return
	}
	delete(s.chatHeldReads, id)
	if at, ok := s.chatReadAt[id]; ok && at == held.mark {
		if held.had {
			s.chatReadAt[id] = held.previous
		} else {
			delete(s.chatReadAt, id)
		}
	}
	if held.opened != nil {
		s.chatBubbleOpen[id] = held.opened
	}
	s.update(func() {})
}

func chatReadBackoff(tries int) time.Duration {
	d := 400 * time.Millisecond
	for i := 1; i < tries && d < chatReadTryCap; i++ {
		d *= 2
	}
	return min(d, chatReadTryCap)
}

func chatLastReply(records []source.TurnRecord) (source.TurnRecord, bool) {
	for i := len(records) - 1; i >= 0; i-- {
		if strings.TrimSpace(records[i].Reply) != "" {
			return records[i], true
		}
	}
	return source.TurnRecord{}, false
}

// agentInFleet finds an agent on this machine's workspaces, whichever one is open.
func (s *Store) agentInFleet(id string) (FleetAgent, bool) {
	for _, ws := range s.localWorkspaces() {
		for _, a := range ws.Agents {
			if a.ID == id {
				return a, true
			}
		}
	}
	return FleetAgent{}, false
}

// chatLater runs fn on the update loop after d, unless the app is gone.
func (s *Store) chatLater(d time.Duration, fn func()) {
	if s.update == nil || s.ctx == nil {
		return
	}
	up, ctx := s.update, s.ctx
	time.AfterFunc(d, func() {
		if ctx.Err() == nil {
			up(fn)
		}
	})
}

func (s *Store) chatPick(a FleetAgent, focus bool) {
	if s.linkedFull() {
		// Replying is done in the agent's full view (full_active.go).
		s.openFull(a.ID)
		s.pr.focus = focus
		return
	}
	s.pickAgent(a.ID)
	if focus {
		s.openPrompt()
	}
}

func (s *Store) chatFull(a FleetAgent) {
	s.openFull(a.ID)
}

func (s *Store) stopAgentsChat(c *ui.Context, k Ink, ws *FleetWorkspace, w, h float64, narrow bool) {
	lanes := s.chatStations(ws)
	arts := chatArtifacts(ws, lanes)
	width := f32(max(1, w-s.crewLeft))
	foot := chatFoot(w) + f32(s.pr.grow) // the box's words run to lines: the feed ends over them
	if s.needStripShown() {
		foot += max(needStripH, s.needTall) + 8 // the line of cards that need the person stands over the box (artifact_entry.go)
	}
	if s.pr.trayUp {
		// A phone's tray (model, effort, speak) stands over the box while it has the focus: the
		// feed ends over the tray too, never under its see-through chips (owner 12-19).
		foot += promptTrayRise - 6
	}
	page := ui.Column(c.Key("agents-chat-" + ws.ID)).Absolute().Left(f32(s.crewLeft)).Top(0).Width(width).
		Height(max(1, f32(h)-foot)).Clip()
	page.Children(func() {
		escapedNew := false
		if s.chatNew != "" && c.Shortcut(0, ui.KeyEscape) {
			s.chatNew, escapedNew = "", true // a + opened closes before the page's own Back
		}
		if narrow {
			// A portrait phone has one column: the feed takes the whole width, and the bench and
			// the shelf are stations behind the tabs over it (owner 12-10: 适配手机竖屏). Back closes
			// a station before it leaves the page.
			// The screen is the chat's alone (owner 12-17: 「这一屏只显示chat页面即可，bench和shelf都可以在胶囊里
			// 打开」): no tabs over it; the capsule's lists open the bench and the shelf (ALL ›), each a
			// page of its own with its way back.
			if s.chatSheet != "" {
				if !escapedNew && c.Shortcut(0, ui.KeyEscape) {
					s.chatSheet = ""
				}
				s.chatPhoneBack(c, k, width)
				ui.Box(c.Key("chat-station-" + s.chatSheet)).FillWidth().Height(max(1, f32(h)-foot-44)).Background(k.Paper).
					Transition(phoneStation).Children(func() { // eases in (phone_motion.go)
					ui.Scroll(c.Key("chat-sheet-" + s.chatSheet)).FillWidth().FillHeight().Children(func() {
						ui.Column(c).FillWidth().Padding(8, 10).Gap(6).Children(func() {
							if s.chatSheet == "bench" {
								all := s.benchOf(lanes)
								s.chatSideHead(c, k, width-21, "bench", benchTitle(all))
								s.chatNewAgentRows(c, k, width-21)
								for _, a := range all {
									s.chatSideAgent(c, k, ws, a)
								}
								return
							}
							s.chatSideHead(c, k, width-21, "shelf", s.shelfTitleNow(arts.total(), len(shellsOf(ws))))
							s.chatNewArtifactRows(c, k, width-21) // the kinds the room's makers make
							s.shelfSecret(c, k, width-21)         // its box, under the row it came from
							s.shelfAgentErr(c, k, width-21)       // the agent in full's failure
							for _, a := range shellsOf(ws) {
								s.chatSideShell(c, k, a, width-21)
							}
							for _, it := range s.shelfOf(ws, lanes) { // in the desk's order
								s.chatSideArtifact(c, k, ws, it, width-21)
							}
						})
					})
				})
				return
			}
			s.chatFeed(c, k, ws, lanes, arts, width, true)
			return
		}
		// Bench & Shelf, the conversation (the chat, or the agent in full), and an artifact's card
		// beside it where there is room for both (artifact_pane.go). With no room the card the
		// person opened takes the conversation's column, and closing it shows the conversation again.
		benchW := s.benchWidth(width)
		activeW := max(1, width-benchW)
		rowH := max(1, f32(h)-foot)
		pane := s.paneLayoutIn(activeW)
		ui.Row(c).Width(width).FillHeight().MinHeight(0).AlignItems(ui.Stretch).Children(func() {
			s.chatSide(c, k, ws, lanes, benchW, rowH)
			if pane.id != "" && pane.w == 0 {
				s.artifactColumn(c, k, pane.id, activeW, rowH, false)
				return
			}
			convW := activeW - pane.w
			if pane.tab {
				convW -= paneTabW
			}
			// Each in a box of its own width: both grow, and would share the row in halves.
			ui.Row(c.Key("side-chat")).Width(convW).FillHeight().MinHeight(0).Clip().Children(func() {
				if s.full != "" {
					s.chatFullColumn(c, k, convW, rowH) // an agent in full stands in the column (full_active.go)
					return
				}
				s.chatFeed(c, k, ws, lanes, arts, convW, false)
			})
			if pane.tab {
				s.paneTab(c, k) // the hidden pinned card's way back
				return
			}
			if pane.id == "" {
				return
			}
			side := ui.Row(c.Key("side-item")).Width(pane.w).FillHeight().MinHeight(0)
			s.chatTourMark("pinned", side)
			side.Children(func() {
				s.artifactColumn(c, k, pane.id, pane.w, rowH, pane.docked)
				s.paneLine(c, k, activeW, pane.w, rowH)
			})
		})
	})
	c.After(30 * time.Second)
}

// chatKeepFoot keeps what stood at the feed's foot there as its height changes (the keyboard,
// the tray, the hero folding, the box growing), for a reader of older turns too: the turns move
// up by what the keyboard took, as a chat's do (owner 12-19 L357: 「手机键盘popout需要把对话对应顶起」).
// A reader at the end is pinned there by the tail; one scrolling keeps the finger's place.
func (s *Store) chatKeepFoot(pinned bool) {
	h := s.chatViewH
	if h <= 0 {
		return
	}
	if was := s.chatAnchorH; !pinned && was > 0 && was != h && !s.chatScroll.Scrolling() {
		s.chatScroll.Y = keepFootY(s.chatScroll.Y, was, h)
	}
	s.chatAnchorH = h
}

// chatFootGrew is whether the feed grew under a reader who stands where its end was: a question came
// up in the last block, a cleared block came back, a block out of sight was taller than it was last
// drawn. Their place is the new end, or what they are asked stands under the box (owner 12-25).
func (s *Store) chatFootGrew() bool {
	sc := &s.chatScroll
	return !s.chatLetFoot && s.chatFootAt >= 0 && !sc.Scrolling() && sc.Y >= s.chatFootAt-2 && sc.Y < sc.MaxY-0.5 && sc.MaxY > s.chatFootAt+0.5
}

// chatFootMark notes the end the reader stands on. One on its way there keeps the end it set out for.
func (s *Store) chatFootMark(atFoot, pinned bool) {
	s.chatJumped = s.slips.jump != "" || s.chatJumped && atFoot && !pinned
	switch {
	case s.chatLetFoot || s.chatJumped:
		s.chatFootAt, s.chatLetFoot = -1, false
	case s.chatScroll.Scrolling():
	case atFoot:
		s.chatFootAt = s.chatScroll.MaxY
	default:
		s.chatFootAt = -1
	}
}

// keepFootY is where a feed scrolled to y, shown was high and now h, keeps its foot.
func keepFootY(y float32, was, h float64) float32 {
	return max(0, y+float32(was-h))
}

func (s *Store) chatFeed(c *ui.Context, k Ink, ws *FleetWorkspace, lanes chatStations, arts stationArtifacts, width float32, narrow bool) {
	col := ui.Column(c).Width(width).Grow(1).FillHeight().MinHeight(0).Clip()
	if narrow {
		col.Key("chat-station-").Transition(phoneStation) // back from the bench or the shelf, it eases in (phone_motion.go)
	}
	col.Children(func() {
		_, height := innerSize(c)
		if k.sorbet != nil {
			compact := height <= 580 || s.pr.trayUp
			s.sorbetHero(c, k, width, compact, lanes.feed, lanes.hitl)
		} else {
			s.chatFeedHeader(c, k, ws, lanes, arts)
		}
		s.looseRefresh(ws.ID, false)
		tail := ws.ID + "/" + strconv.Itoa(len(s.loose.words))
		// The keyboard coming up, the phone's tray, the box growing a line or the hero collapsing
		// must keep readers who were at the end pinned there, in every look (owner 12-18 L322:
		// 「手机输入时键盘出现，正文跟着走」). Leave readers of older turns alone.
		tail += fmt.Sprintf("/%g/%g/%t/%g", width, height, s.pr.trayUp, s.pr.grow)
		if k.sorbet != nil {
			tail += "/" + strconv.Itoa(len(s.loose.swallow))
			if s.pr.trayUp && len(s.loose.words) > 0 {
				tail += "/" + strconv.Itoa(len(s.pr.shown))
			}
		}
		if n := len(lanes.feed); n > 0 {
			a := lanes.feed[n-1]
			tail += fmt.Sprintf("/%s/%v", a.ID, s.chatAt(a))
		}
		atFoot := s.chatScroll.Y >= s.chatScroll.MaxY-32
		if s.chatAway {
			atFoot = s.chatScroll.Y >= s.chatScroll.MaxY-2
		}
		pinned := tail != s.chatTail && atFoot || s.chatFootGrew()
		if pinned {
			s.chatScroll.Y = math.MaxFloat32
		}
		s.chatKeepFoot(pinned)
		s.chatTail = tail
		atFoot = atFoot || pinned
		s.chatFootMark(atFoot, pinned)
		following := atFoot || s.chatScroll.Scrolling()
		if !following {
			s.chatAway = true
		} else if !s.chatScroll.Scrolling() {
			s.chatAway = false
		}
		s.chatNewWatch(ws.ID, lanes.feed, following)
		turns := ui.Scroll(c.Key("chat-turns")).FillWidth().Grow(1).Shrink(1).MinHeight(0).TrackScroll(&s.chatScroll).
			HandleInput(s.chatBounceTake).
			Draw(func(_ *ui.Painter, r ui.Rect) {
				s.chatViewH = float64(r.H)
				if s.chatAnchorH > 0 && s.chatViewH != s.chatAnchorH {
					s.update(func() {}) // the next frame keeps the foot (chatKeepFoot)
				} else if s.chatFootGrew() {
					s.update(func() {}) // laid out taller than it was read: the next frame follows it
				}
			})
		s.chatTourMark("feed", turns)
		starters := s.starterShown(len(lanes.feed))
		turns.Children(func() {
			pad := float32(18)
			if narrow {
				pad = 10
				if k.sorbet != nil {
					pad = sorbetMargin
				}
			}
			body := ui.Column(c.Key("chat-turns-body")).Width(width).Padding(10, pad, 12, pad).Gap(10)
			if k.sorbet != nil {
				body.Padding(0, pad, 14, pad)
			}
			body.Translate(0, s.chatBounceShift(c, body)).Children(func() {
				if len(lanes.feed) == 0 && len(s.loose.words) == 0 && !starters {
					ui.Text(c, "No one is talking yet. Say something, or @ an agent on the bench to start.").Font(k.face()).FontSize(13).TextColor(k.Muted).Wrap()
				}
				// Only the rows in sight are built: a phone pans a busy conversation without
				// reshaping 60 messages a frame (owner 12-10: 滑动有点不跟手). A row knows its
				// height from the frame it was last built in; before that it is built once.
				// "At the foot" is MaxFloat32 until the scroll clamps it: in sight is read against where
				// the scroll can really be, or every row past the first frame stands blank.
				at := min(float64(s.chatScroll.Y), max(0, float64(s.chatScroll.MaxY)))
				top := at - 200
				bottom := at + s.chatViewH + 200
				y, last := 0.0, 0.0
				inSight, laid := map[string]bool{}, s.chatViewH > 0
				for _, a := range lanes.feed {
					// A line where the day changes; a block's own order may run a little back.
					if said := s.chatAtOf(a); said > last {
						if day := chatDayLine(last, said); day != "" {
							line := chatTimeRule(c, k, "chat-day-"+day, day)
							y += float64(max(line.Bounds().H, 20)) + 10
						}
						last = said
					}
					h := float64(s.chatRowH[a.ID])
					if y < at+s.chatViewH && y+h > at {
						inSight[a.ID] = true
					}
					if h > 0 && !s.chatRowNew[a.ID] && (y+h < top || y > bottom) {
						ui.Box(c).Height(float32(h)) // in sight: a placeholder keeps the flow
						y += h + 10
						continue
					}
					row := s.chatMessage(c, k, ws, a, arts.byAgent[a.ID], max(1, width-2*pad))
					if b := row.Bounds(); b.H > 0 {
						if s.chatRowH == nil {
							s.chatRowH = map[string]float32{}
						}
						s.chatRowH[a.ID] = b.H
						delete(s.chatRowNew, a.ID)
						y += float64(b.H) + 10
					} else {
						// Measured on the next frame, so it is built then too, in sight or not: left out, it
						// kept the height of long ago, and the feed's end stood at one place with it, at another without.
						if s.chatRowNew == nil {
							s.chatRowNew = map[string]bool{}
						}
						s.chatRowNew[a.ID] = true
						y += 200
						laid = false
					}
				}
				if !laid {
					inSight = nil
				}
				if s.slipViewLaid(ws.ID, inSight) {
					// A quiet feed must draw again after measuring its rows. Otherwise the first
					// visible pages may wait until the bound and go with all the others.
					c.Invalidate()
				}
				s.looseFeed(c, k, max(1, width-2*pad))
			})
		})
		if starters {
			s.emptyStartersRow(c, k, width, narrow) // at the feed's foot, over the box (empty_starters.go)
		}
		if n := len(s.chatNewIds); n > 0 && !s.chatScroll.Scrolling() {
			s.chatNewPill(c, k, n)
		}
	})
}

// chatNewWatch notices messages that arrive while the reader is looking at older ones.
// At the foot the reader sees everything (baseline follows); away from it, new or changed
// agents stay in chatNewIds until the reader scrolls down or presses the jump pill.
func (s *Store) chatNewWatch(wsID string, feed []FleetAgent, atFoot bool) {
	if s.chatSeenWS != wsID || s.chatSeen == nil {
		s.chatSeenWS = wsID
		s.chatSeen = make(map[string]float64, len(feed))
		for _, a := range feed {
			s.chatSeen[a.ID] = s.chatAt(a)
		}
		s.chatNewIds = nil
		return
	}
	if atFoot {
		fresh := make(map[string]float64, len(feed))
		for _, a := range feed {
			fresh[a.ID] = s.chatAt(a)
		}
		s.chatSeen, s.chatNewIds = fresh, nil
		return
	}
	for _, a := range feed {
		at := s.chatAt(a)
		if seen, ok := s.chatSeen[a.ID]; !ok || seen != at {
			if s.chatNewIds == nil {
				s.chatNewIds = map[string]bool{}
			}
			s.chatNewIds[a.ID] = true
		}
	}
}

// chatJumpFoot returns the feed to its newest message; pressed on the new-message pill.
func (s *Store) chatJumpFoot() {
	s.chatNewIds = nil
	s.chatJumped = false
	s.chatFootAt = s.chatScroll.MaxY // the end it glides to; grown on the way, the feed goes on to the new one
	s.chatScroll.ScrollTo(0, math.MaxFloat32, ui.Smooth)
}

// chatOwnSend takes the feed to its end as the person says something on the chat page: their
// words are the newest there, and they read on from them. The new-message pill is for what was
// said while they read older turns: it stood over their own words, which they had to press it
// to see.
func (s *Store) chatOwnSend() {
	if s.full == "" && s.stop == StopAgents {
		s.chatJumpFoot()
	}
}

// chatNewPill is the quiet way down: while older messages are being read, a new arrival
// shows here (not as a surprise edit at the foot). Pressing it glides to the newest message.
func (s *Store) chatNewPill(c *ui.Context, k Ink, n int) {
	words := "1 new message"
	if n > 1 {
		words = fmt.Sprintf("%d new messages", n)
	}
	ui.Row(c.Key("chat-new-row")).Absolute().Left(0).Right(0).Bottom(12).Justify(ui.Center).ZIndex(20).PassThrough().Children(func() {
		tapFeel(ui.Row(c.Key("chat-new-pill")).Height(40).Padding(0, 15).Gap(7).AlignItems(ui.Center).Radius(k.R(20)).
			Background(k.Ink).Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Children(func() {
			ui.Text(c, "↓").Font(k.face()).FontSize(15).FontWeight(700).TextColor(k.Paper).NoWrap()
			ui.Text(c, words).Font(k.face()).FontSize(12.5).FontWeight(700).TextColor(k.Paper).NoWrap()
		}).Label(words+". Jump to latest").Tooltip("Jump to latest messages").OnClick(s.chatJumpFoot), k.Ink, k.R(20))
	})
}

func (s *Store) chatFeedHeader(c *ui.Context, k Ink, ws *FleetWorkspace, lanes chatStations, arts stationArtifacts) {
	ui.Row(c).FillWidth().Padding(8, 12).Gap(8).AlignItems(ui.Center).Children(func() {
		active := map[string]bool{}
		for _, a := range lanes.feed {
			active[a.ID] = true
		}
		chatCaption(c, k, fmt.Sprintf("%d ACTIVE", len(active)), k.Muted)
		if words := chatHitlWords(lanes.hitl); words != "" {
			ui.Spacer(c)
			chatCaption(c, k, words, k.Wait)
		}
	})
}

// chatHitlWords is the feed head's count of what wants the owner, in the capsule list's words
// (dock_merged.go): the waiting "need you", the unread "replied" — one list, one count on both.
func chatHitlWords(hitl []FleetAgent) string {
	waiting := 0
	for _, a := range hitl {
		if a.Phase == "waiting" {
			waiting++
		}
	}
	var parts []string
	if waiting > 0 {
		parts = append(parts, fmt.Sprintf("%d NEED YOU", waiting))
	}
	if r := len(hitl) - waiting; r > 0 {
		parts = append(parts, fmt.Sprintf("%d REPLIED", r))
	}
	return strings.Join(parts, " · ")
}

func (s *Store) chatMessage(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, artifacts []FleetAttachment, width float32) ui.Element {
	status, watching := s.chatBlockStatus(a)
	unread := s.chatUnread(a)
	if s.chatShown == nil {
		s.chatShown = map[string]bool{}
	}
	s.chatShown[a.ID] = true
	if s.chatClearPending(a.ID) {
		return s.chatClearedLine(c, k, a, width)
	}
	read, reply := chatActions(status, unread)
	if shelfTouch(c) && (read || reply) {
		return s.chatSwipeBlock(c, k, a, read, reply, width, func() ui.Element {
			return s.chatBlock(c, k, ws, a, artifacts, width, status, watching, read, reply)
		})
	}
	return s.chatBlock(c, k, ws, a, artifacts, width, status, watching, read, reply)
}

// chatBlock is an agent's block in the feed: its face, its head and words, and its acts.
func (s *Store) chatBlock(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, artifacts []FleetAttachment, width float32, status string, watching, read, reply bool) ui.Element {
	turn := TurnViewOf(s.activityOf(a))
	row := ui.Row(c.Key("chat-agent-" + a.ID)).Width(width).AlignItems(ui.Start).Gap(9).
		Transition(slipIn)
	if s.gulp.id == a.ID {
		if b := row.Bounds(); b.W > 0 && b.H > 0 {
			s.gulp.row = b
		}
	}
	if s.slips.jump == a.ID {
		row.ScrollIntoView()
		s.slips.jump = ""
	}
	if s.slips.flash == a.ID && time.Now().Before(s.chatFlashUntil) {
		row = row.Radius(k.R(10)).InsetShadow(0, 0, 0, 1, k.Seal)
	}
	if k.sorbet != nil {
		row.Padding(3, 0)
	}
	size := float32(32)
	if k.sorbet != nil {
		size = sorbetAgentFace
	}
	inner := max(1, width-size-9)
	row.Children(func() {
		s.chatFace(c, k, a, s.chatFaceStatus(a, status, watching), size, func() { s.chatFull(a) })
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(4).Children(func() {
			word, tone := s.shownWord(a.ID, status, agentWord(a, status))
			if watching {
				word, tone = s.chatWatchWords(a)
			}
			col, weight := stateColor(k, status)
			head := s.slipHead(c, k, a, word, toneColor(k, tone, col), weight, turn)
			caption, captionOK := s.chatWords(c, k, ws, a, status, turn, inner)
			s.chatWatchPanel(c, k, a, inner, head, caption, captionOK)
			s.chatQuestion(c, k, a, inner)
			s.chatAttachments(c, k, artifacts, true, inner)
			s.chatActionRow(c, k, a, read, reply)
			s.chatActLine(c, k, a, inner) // who answered or stopped it, in a sandbox (room_turn_acts.go)
		})
	})
	return row
}

// chatFaceStatus is the state a timeline face is inked in. An agent watching through a monitor
// or its subagents wears the bench's own resting face, not a working lap: one agent, one status
// icon across the room (owner 12-12: 两个agent status图标不统一).
func (s *Store) chatFaceStatus(a FleetAgent, status string, watching bool) string {
	if watching {
		return s.benchStatus(a)
	}
	return status
}

// chatActions is which buttons a timeline block offers. A running agent (working, or watching a
// monitor or subagent) is never marked read: its turn is not over, so only Reply stands (owner
// 12-10: 运行状态不该有mark read). A waiting one takes words too.
func chatActions(status string, unread bool) (read, reply bool) {
	running := status == "working"
	return unread && !running, unread || running || status == "waiting"
}

// chatFace is an agent's face at size d. status may come as a phase (thinking, replied): it is
// inked first, for a phase has no avatar art, and FaceOf would fall back to the shell's terminal
// mark (owner 12-10: 图标不对 — a read agent still on phase replied drew a terminal).
func (s *Store) chatFace(c *ui.Context, k Ink, a FleetAgent, status string, d float32, press func()) {
	status = inkStatusOf(status)
	// Under a finger the face takes its press a little past its round, into the gutter it
	// stands in (hit_slop.go).
	m := hitSlop(c, d, d, 3, 3)
	var face ui.Element
	el := tapFeelIn(slopBox(c.Key("chat-face-"+a.ID), d, d, m).Label(a.Name).OnClick(press), k.Ink, k.FaceR(d/2), m).Children(func() {
		face = slopFace(ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper)).Children(func() {
			s.agentFace(c, k, a.ID, a.Harness, status, a.Orch, d, weightFor(d))
		})
	})
	if s.agentTakesDrops(el, a.ID, a.Name) {
		face.Border(1, k.Gold)
	}
	s.agentHold(el, a.ID, a.Name)
}

func chatCaption(c *ui.Context, k Ink, text string, color ui.Color) ui.Element {
	if k.sorbet != nil {
		return ui.Text(c, text).Font(k.Face).FontWeight(700).FontSize(12).TextColor(color).SingleLine().Shrink(1)
	}
	return ui.Text(c, text).Font(Mono).FontSize(10).LetterSpacing(0.8).TextColor(color).SingleLine()
}

// chatFoldLink is a long bubble's fold, inside it on its words' fade (owner 12-18 D3): "Show
// all · +N lines" folded, "Show less" open. It is words, not a button: the bubble's own press opens
// and folds it, so a pill no longer looks like an act on the agent's whole turn.
func chatFoldLink(c *ui.Context, k Ink, id chatBubbleKey, open bool, more int, align ui.Align) ui.Element {
	word, glyph := chatFoldWords(open, more), "fold"
	if open {
		glyph = "unfold"
	}
	return ui.Row(c.Key(chatBubbleKeyed("chat-bubble-fold", id))).AlignSelf(align).AlignItems(ui.Center).Gap(3).Children(func() {
		ui.Text(c, word).Font(k.face()).FontSize(12).FontWeight(600).TextColor(k.SealText).SingleLine()
		chatGlyph(c, glyph, k.SealText, 11)
	})
}

// chatFoldWords is what a fold says: how much is under it, or how to put it back.
func chatFoldWords(open bool, more int) string {
	switch {
	case open:
		return "Show less"
	case more <= 0: // its end is not here to count (prompt_cut.go)
		return "Show all"
	case more == 1:
		return "Show all · +1 line"
	default:
		return fmt.Sprintf("Show all · +%d lines", more)
	}
}

// chatOpenWorkspace follows the confirmation card. Keep the current room
// and scroll target intact if the switch is still pending or fails.
func (s *Store) chatOpenWorkspace(wsID, agentID string) {
	if s.pending || s.ctx == nil {
		return
	}
	s.switchFrontThen(wsID, func(ok bool) {
		if !ok {
			return
		}
		s.m17BarClose()
		s.open = wsID
		s.goStop(StopAgents)
		if a := s.slipAgent(agentID); a != nil {
			s.chatFind(*a)
		}
	})
}

// chatFind is a press on a face of the HITL box (owner 12-10): its message is brought into sight and
// flashes in the feed; waiting, it is also picked, its question and rows opening in the box.
func (s *Store) chatFind(a FleetAgent) {
	s.slips.jump = a.ID
	s.slips.flash = a.ID
	const highlight = 1200 * time.Millisecond
	s.chatFlashUntil = time.Now().Add(highlight)
	s.wakeAfter(highlight)
	if a.Phase == "waiting" || s.chatUnread(a) {
		// Waiting or replied: the box over the composer takes it (its question, rows, or reply).
		s.chatPick(a, a.Phase == "waiting")
	}
}

// chatWords is an agent's message: every prompt of its round, then — only a reply in a bubble
// (owner 12-10: 没产生回复前的thinking和tool_call可以不要气泡，回复才要气泡). While it works, what it
// thinks, the tool it is on and what it is watching are plain lines, so the block says what it does.
// It gives back the line saying what it watches, if it drew one, so the block can make it pressable.
func (s *Store) chatWords(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView, width float32) (watch ui.Element, ok bool) {
	replies := s.chatReplies(a, turn)
	s.chatReplyBubbles(c, k, ws, a, replies, width, func() {
		for _, p := range s.chatCurrentPrompts(a, status, turn, replies) {
			s.chatPromptBubble(c, k, ws, a, p, width*0.8, false)
		}
		if q := turn.PendingInput; q != nil && strings.TrimSpace(*q) != "" {
			for _, p := range s.loosePrompts(a, roundPrompt{text: strings.TrimSpace(*q)}) {
				s.chatPromptBubble(c, k, ws, a, p, width*0.8, true)
			}
		}
	})
	if status == "working" {
		said := ""
		if turn.Latest != nil && turn.Latest.Tone == "working" {
			if t := strings.TrimSpace(turn.Latest.Text); t != "Working…" {
				said = t
			}
		}
		// The line keeps its place while the agent works, said or not: it came and went every few
		// seconds ("Beaming_ (50s · 96 tokens)"), and Reply and Stop under it jumped ~23 px, so a
		// press aimed at Stop landed on the feed (QA 0.8.218: a member's Stop "did nothing").
		if said == "" {
			said = " "
		}
		ui.Text(c.Key("chat-working-"+a.ID), said).FontSize(13.5).TextColor(k.InkSoft).Wrap().MaxLines(3)
		if n := len(turn.Tools); n > 0 {
			chatCaption(c, k, "›_ "+turn.Tools[n-1], k.Muted)
		}
		if w, _ := s.chatWatchWords(a); w != "" {
			// What it is watching, not only that it watches (owner 12-10: 不知道agent在做什么).
			line := "… " + w
			if what := s.chatWatchingWhat(a); what != "" {
				line += " · " + what
			}
			return chatCaption(c, k, line, k.Watch), true
		}
	}
	return ui.Element{}, false
}

// chatCurrentPrompts is the round the agent is in, drawn after the replies it has given: while it
// works, from the prompt that started the round (from idle) through every prompt appended since
// (owner 12-11). Once it is done, only a recorded turn still open has prompts of its own.
func (s *Store) chatCurrentPrompts(a FleetAgent, status string, turn TurnView, replies []chatReply) []roundPrompt {
	if len(replies) > 0 && replies[len(replies)-1].at == 0 {
		return nil // the report filled the latest reply and already supplied its prompt
	}
	act := s.activityOf(a)
	live := a.Phase == "thinking" || a.Phase == "waiting" ||
		act != nil && (act.Phase == "thinking" || act.Phase == "waiting")
	records := s.chatRoundRecords(a, s.slipTurns(a))
	if live {
		prompts, _ := s.slipRoundFrom(a, status, turn, records)
		// A prompt already drawn above its reply is not drawn again for the round.
		var current []roundPrompt
		for _, p := range prompts {
			shown := false
			for _, r := range replies {
				for _, q := range r.prompts {
					if q.text == p.text && p.at == q.at {
						shown = true
					}
				}
			}
			if !shown {
				current = append(current, p)
			}
		}
		// Words taken into the turn now running, after its prompts (loose_inner_takes.go).
		if n := len(records); n > 0 && turnRecordOpen(records[n-1]) {
			current = append(current, s.looseTakenWithin(a.ID, records[n-1].StartedAt, 0, records[n-1].Prompt)...)
		}
		return current
	}
	if len(records) > 0 && (turnRecordOpen(records[len(records)-1]) || stoppedBeforeReply(records[len(records)-1])) {
		return s.chatReplyPrompt(a, recordPrompt(records[len(records)-1]))
	}
	return nil
}

// stoppedBeforeReply is a turn that ended with no reply (stopped by Esc or a room's Stop, or failed):
// no reply bubble carries its prompt, so the round keeps it, or the block would stand empty (QA
// 0.8.207: a stopped block lost its prompt bubble).
func stoppedBeforeReply(r source.TurnRecord) bool {
	return r.Final && strings.TrimSpace(r.Reply) == "" && realPrompt(r.Prompt)
}

// chatFoot is the room the chat page leaves under it for the composer and the bar.
func chatFoot(w float64) float32 {
	if dockMergedOn {
		// One row: the capsule, or the box in its place (dock_merged.go).
		return dockH + dockBottom + 10
	}
	if w <= p6NarrowW {
		return 154
	}
	return 118
}

// inkStatusOf is a face status from either wording: a phase (thinking, replied) is inked; an ink
// status is returned as it is.
func inkStatusOf(status string) string {
	switch status {
	case "thinking", "replied":
		return InkStatus(status)
	}
	return status
}

// chatWatchingWhat is, in a line, what a watching agent is on: its running subagent's latest, or the
// monitor's description and last event (owner 12-10: a bare "Working…" said nothing of the work).
func (s *Store) chatWatchingWhat(a FleetAgent) string {
	for _, sub := range s.subsOf(a.ID) {
		if sub.State != "running" {
			continue
		}
		if t := strings.TrimSpace(sub.Latest); t != "" {
			return oneLine(t)
		}
		if t := strings.TrimSpace(sub.Description); t != "" {
			return oneLine(t)
		}
	}
	for _, m := range s.monsOf(a.ID) {
		if m.Description != "" {
			line := oneLine(m.Description)
			if m.LastEvent != nil && strings.TrimSpace(*m.LastEvent) != "" {
				line += " · " + oneLine(*m.LastEvent)
			}
			return line
		}
	}
	return ""
}

func oneLine(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// chatPhoneBack is the head of a phone's bench or shelf page: ‹ Chat, the way back.
func (s *Store) chatPhoneBack(c *ui.Context, k Ink, width float32) {
	ui.Row(c).Width(width).Height(44).Padding(0, 6).AlignItems(ui.Center).Children(func() {
		tapFeel(ui.Row(c.Key("chat-back")).Height(36).Padding(0, 10).Gap(4).Radius(k.R(10)).AlignItems(ui.Center).
			Label("Back to the chat").OnClick(func() { s.chatSheet = "" }), k.Ink, k.R(10)).Children(func() {
			ui.Text(c, "‹").Font(k.face()).FontSize(22).TextColor(k.Ink).PassThrough()
			ui.Text(c, "Chat").Font(k.face()).FontSize(15).FontWeight(600).TextColor(k.Ink).PassThrough()
		})
	})
}
