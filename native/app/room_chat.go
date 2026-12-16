package app

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE ROOM'S CHAT ON THE CHAT PAGE (owner 2026-12-16: 「users可直接在群聊中聊天，@agent
// 自动把未读当作上下文输入」). The box is a chat box here: words with no one named are
// said to the room, everyone sees them, and no agent starts; "@Name …" (or the box's
// own agent) reaches that one agent, given — below its words — what it has not seen
// in the room since it was last @'d (main/room-log.ts). Older messages are the
// agent's to look up itself with `cookrew room search`, which every agent of the room
// is told about the way it is told about the TODO board (main/room-prompt.ts).

// roomChat is the room's chat as this window last read it.
type roomChat struct {
	ws      string
	entries []source.RoomLogEntry
	at      time.Time
	busy    bool
	// refused: this machine keeps no room the box may use (an older Mac, or a guest's view of
	// the owner's): the box is as it was before the room.
	refused bool
	// gone is a failed delivery let go (dismissed, or sent again): "entryID:terminalID".
	gone map[string]bool
}

const (
	// roomChatEvery is how often the chat page reads the room again while it is in front.
	roomChatEvery = 2 * time.Second
	// roomChatShown is how many of the room's own messages the timeline keeps in sight.
	roomChatShown = 30
	// roomChatPlaceholder says where Enter goes when no agent is in the box.
	roomChatPlaceholder = "Say something to the room · @ an agent to give it work"
	// roomDockLift is how far the capsule stands over the room's box (dock.go, chatFootH).
	roomDockLift = dockH + 8
	// roomChatPlaceholderNarrow is the same on a phone's narrow box, whole.
	roomChatPlaceholderNarrow = "Chat, or @ an agent"
)

// roomChatOn: the chat page is in front and its machine keeps a room's chat.
func (s *Store) roomChatOn() bool {
	_, ok := s.src.(source.RoomLogBook)
	if !ok || !s.agentsChatOn() {
		return false
	}
	ws := s.openWorkspace()
	return !(s.room.refused && ws != nil && s.room.ws == ws.ID)
}

// roomRefresh reads the room's chat, at most every roomChatEvery (force: now).
func (s *Store) roomRefresh(wsID string, force bool) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok || wsID == "" {
		return
	}
	if s.room.ws != wsID {
		s.room = roomChat{ws: wsID}
	}
	if s.room.busy || (!force && time.Since(s.room.at) < roomChatEvery) {
		return
	}
	s.room.busy = true
	cardCall(s, func(ctx context.Context) ([]source.RoomLogEntry, error) {
		return book.RoomLogList(ctx, wsID, 200)
	}, func(list []source.RoomLogEntry, err error) {
		if s.room.ws != wsID {
			return
		}
		s.room.busy, s.room.at = false, time.Now()
		if err == nil {
			s.room.entries = list
		}
		var he *api.HTTPError
		if errors.As(err, &he) && (he.Status == 404 || he.Status == 403) {
			s.room.refused = true
		}
	})
}

// roomSays is the room's own messages the timeline shows: what was said to the room, the newest.
func (s *Store) roomSays(wsID string) []source.RoomLogEntry {
	if s.room.ws != wsID {
		return nil
	}
	var says []source.RoomLogEntry
	for _, e := range s.room.entries {
		if e.Kind == "say" {
			says = append(says, e)
		}
	}
	if len(says) > roomChatShown {
		says = says[len(says)-roomChatShown:]
	}
	return says
}

// roomTakes sends the box's words through the room on the chat page: every agent the words @
// is given them, with what it has not read; with no one named they are said to the room. An
// agent named alone that waits on a question has its question answered with the words instead.
// Bare words to nobody are nothing (false: promptSubmit goes on as before).
func (s *Store) roomTakes(to string, text string, item *promptArtifact, arts []promptArtifact, rows []whoRow) bool {
	if !s.roomChatOn() {
		return false
	}
	ws := s.openWorkspace()
	words := jsTrim(withItemRef(text, item, arts))
	if words == "" {
		return false
	}
	d := s.promptDraft(to)
	back := func() {
		if *s.promptDraft(to) == "" {
			*s.promptDraft(to) = text
			s.pr.bufSet = false
		}
	}
	refs := roomRecipients(words, rows)
	if len(refs) == 0 {
		*d = ""
		s.roomSay(ws.ID, words, back)
		return true
	}
	ids := make([]string, len(refs))
	names := make([]string, len(refs))
	for i, r := range refs {
		ids[i], names[i] = r.id, r.name
	}
	if len(ids) == 1 {
		if menu := s.liveMenu(ids[0]); menu != nil {
			// It is waiting on a question: words queued behind it would never come (prompt_send.go).
			answer := withoutRefs(words, refs)
			if !hasWordsRow(menu) || answer == "" {
				// Its question stands under its message in the chat: bring it into sight; the words stay.
				if a := s.slipAgent(ids[0]); a != nil {
					s.chatFind(*a)
				}
				s.promptError(names[0] + " is waiting on a question: tap an option under its message.")
				return true
			}
			*d = ""
			s.answerMenu(ids[0], menu, map[string]any{"kind": "words", "text": answer}, back)
			s.leaveToast(names[0], shownWords(answer))
			return true
		}
	}
	// "#Name" goes as the command that reaches it; every "@Name" stays: each is a recipient.
	out, _ := saidAs(words, "", arts, nil)
	*d = ""
	s.roomMention(ids, out, back) // its bubble says how it fares (room_delivery.go): no toast ahead of it
	return true
}

// roomRecipients is every agent the words @, once each, in the order named.
func roomRecipients(words string, rows []whoRow) []nameRef {
	var out []nameRef
	for _, r := range agentRefs(words, rows, "") {
		if !slices.ContainsFunc(out, func(o nameRef) bool { return o.id == r.id }) {
			out = append(out, r)
		}
	}
	return out
}

// withoutRefs is the words with the names taken out.
func withoutRefs(words string, refs []nameRef) string {
	u := u16Of(words)
	sorted := slices.Clone(refs)
	slices.SortFunc(sorted, func(a, b nameRef) int { return a.start - b.start })
	out, at := "", 0
	for _, r := range sorted {
		if r.start >= at {
			out += u.slice(at, r.start)
			at = r.end
		}
	}
	return jsTrim(out + u.slice(at, len(u)))
}

// roomSay says words to the room; back puts them in the box again when they did not go.
func (s *Store) roomSay(wsID, text string, back func()) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok {
		back()
		return
	}
	cardCall(s, func(ctx context.Context) (source.RoomLogEntry, error) {
		return book.RoomLogSay(ctx, wsID, text)
	}, func(e source.RoomLogEntry, err error) {
		if err != nil {
			back()
			s.promptError("Not said: " + err.Error())
			return
		}
		s.roomKeep(wsID, e)
		s.chatScroll.Y = math.MaxFloat32
	})
}

// roomKeep keeps an entry this window wrote, until the next read brings it anyway.
func (s *Store) roomKeep(wsID string, e source.RoomLogEntry) {
	if s.room.ws == wsID && !slices.ContainsFunc(s.room.entries, func(x source.RoomLogEntry) bool { return x.ID == e.ID }) {
		s.room.entries = append(s.room.entries, e)
	}
}

// roomMention gives the agents named the words (and, from main, each what it has not read). Words
// this app once typed into an agent's own line (live_line.go) come out first, so they do not
// reach it twice.
func (s *Store) roomMention(ids []string, words string, back func()) {
	book, ok := s.src.(source.RoomLogBook)
	if !ok {
		back()
		return
	}
	wsID := s.room.ws
	send := func() {
		cardCall(s, func(ctx context.Context) (source.RoomMentionSent, error) {
			return book.RoomLogMention(ctx, ids, words)
		}, func(sent source.RoomMentionSent, err error) {
			var failed []string
			for _, g := range sent.Sent {
				if g.Error != "" {
					delete(s.sent, g.TerminalID)
					failed = append(failed, s.agentName(g.TerminalID, s.promptRows())+": "+g.Error)
				}
			}
			if err != nil || len(failed) == len(ids) {
				for _, id := range ids {
					delete(s.sent, id)
				}
				back()
				if err != nil {
					failed = []string{err.Error()}
				}
				s.promptError("Not sent: " + strings.Join(failed, "; "))
				return
			}
			if len(failed) > 0 {
				s.promptError("Not sent to " + strings.Join(failed, "; "))
			}
			s.roomKeep(wsID, withDelivery(sent))
			s.chatScroll.Y = math.MaxFloat32
		})
	}
	pending := 0
	for _, id := range ids {
		s.noteInput(id)
		s.markSent(id, words)
		if s.roomAwait == nil {
			s.roomAwait = map[string]string{}
		}
		s.roomAwait[id] = "" // 🔊 reads its reply when it comes
		keys := ""
		if typed := s.lineOf(id).typed; typed != "" {
			if s.lineRebuilt(id) {
				keys = codexClear
			} else {
				keys = lineKeys(typed, "")
			}
		}
		s.endLine(id)
		if keys != "" {
			pending++
			s.typeKeysThen(id, keys, func(error) {
				s.update(func() {
					if pending--; pending == 0 {
						send()
					}
				})
			})
		}
	}
	if pending == 0 {
		send()
	}
}

// roomUnread is how much of the room an @ would bring this agent now: what people said after the
// last @ it was given, to the room or to it — an @ to other agents is theirs (shared/room-log.ts ·
// unreadFor, before the cap).
func (s *Store) roomUnread(id string) int {
	cursor := int64(0)
	for _, e := range s.room.entries {
		if e.Kind == "mention" && slices.ContainsFunc(e.To, func(p source.RoomLogPerson) bool { return p.TerminalID == id }) {
			cursor = max(cursor, e.ID)
		}
	}
	n := 0
	for _, e := range s.room.entries {
		forIt := len(e.To) == 0 || slices.ContainsFunc(e.To, func(p source.RoomLogPerson) bool { return p.TerminalID == id })
		if e.ID > cursor && e.From.TerminalID == "" && forIt { // people's words to the room or to it
			n++
		}
	}
	return n
}

// roomUnreadCap is how many unread messages ride along with an @ (shared/room-log.ts · ROOM_CAP).
const roomUnreadCap = 40

// roomPreview says, over the box, who the words will reach and what goes with them:
// "→ Reviewer +7 · Planner +2", "→ the room", or "" with nothing written.
func (s *Store) roomPreview(words string, rows []whoRow) string {
	if jsTrim(words) == "" {
		return ""
	}
	refs := roomRecipients(words, rows)
	if len(refs) == 0 {
		return "→ the room · everyone sees it, no agent starts"
	}
	parts := make([]string, len(refs))
	older := 0
	for i, r := range refs {
		n := s.roomUnread(r.id)
		parts[i] = r.name
		if n > 0 {
			parts[i] += fmt.Sprintf(" +%d new", min(n, roomUnreadCap))
		}
		// What sending does to it now (owner 12-16 UX audit: the line said who, never what happens).
		if hint := roomFate(statusOfRow(rows, r.id), len(refs) == 1); hint != "" {
			parts[i] += " (" + hint + ")"
		}
		older = max(older, n-roomUnreadCap)
	}
	out := "→ " + strings.Join(parts, " · ")
	if older > 0 {
		out += fmt.Sprintf(" · %d older to search", older)
	}
	return out
}

// roomAddress is Reply on the chat page, and a pick in the who list: the agent's name goes at the
// head of the box's words, and the box stays the room's.
func (s *Store) roomAddress(id string) {
	rows := s.promptRows()
	name := s.agentName(id, rows)
	d := s.promptDraft("")
	if !slices.ContainsFunc(roomRecipients(*d, rows), func(r nameRef) bool { return r.id == id }) {
		*d = "@" + name + " " + strings.TrimLeft(*d, " ")
	}
	s.pr.bufSet = false
	s.pr.who, s.pr.open, s.pr.focus = false, true, true
	s.closeBarCardBut(id)
}

// roomReplyTo is Reply on an agent's message: the words go to that agent, in place of whoever
// the draft's head named (owner 12-16 L250: Reply added its @ in front of another's, and the words
// went to both). An @ inside the words, past the head, stays: it is part of what is said.
func (s *Store) roomReplyTo(id string) {
	rows := s.promptRows()
	d := s.promptDraft("")
	*d = withoutHeadRefs(*d, rows)
	s.roomAddress(id)
}

// withoutHeadRefs is the draft without the @names it starts with.
func withoutHeadRefs(draft string, rows []whoRow) string {
	u := u16Of(draft)
	at := 0
	for at < len(u) && u[at] == ' ' {
		at++
	}
	for _, r := range agentRefs(draft, rows, "") {
		if r.start != at {
			continue
		}
		at = r.end
		for at < len(u) && u[at] == ' ' {
			at++
		}
	}
	return u.slice(at, len(u))
}

// chatItem is one row of the timeline: an agent's round, or a message said to the room.
type chatItem struct {
	agent *FleetAgent
	say   *source.RoomLogEntry
	at_   *source.RoomLogEntry // a person's @ still on its way, or not delivered (room_delivery.go)
	at    float64
	key   string
}

// chatItems is the feed's agents and the room's messages in one time order.
func (s *Store) chatItems(ws *FleetWorkspace, feed []FleetAgent) []chatItem {
	items := make([]chatItem, 0, len(feed))
	for i := range feed {
		// Its place is its latest move in the room too (owner 12-16: agent没有按照时间顺序组织): the
		// tracker's phase time can be days stale for an agent a dispatch woke, the room's is not.
		at := max(s.chatAt(feed[i]), s.roomLatest(feed[i].ID))
		items = append(items, chatItem{agent: &feed[i], at: at, key: feed[i].ID})
	}
	says := s.roomSays(ws.ID)
	for i := range says {
		items = append(items, chatItem{say: &says[i], at: says[i].At, key: fmt.Sprintf("say-%d", says[i].ID)})
	}
	ats := s.roomPending(ws.ID)
	for i := range ats {
		items = append(items, chatItem{at_: &ats[i], at: ats[i].At, key: fmt.Sprintf("at-%d", ats[i].ID)})
	}
	slices.SortStableFunc(items, func(a, b chatItem) int { return compareChatTime(a.at, b.at) })
	return items
}

// roomLatest is when the agent last moved in the room: @'d, or its reply (0 when never).
func (s *Store) roomLatest(id string) float64 {
	at := 0.0
	for _, e := range s.room.entries {
		if e.From.TerminalID == id || slices.ContainsFunc(e.To, func(p source.RoomLogPerson) bool { return p.TerminalID == id }) {
			at = max(at, e.At)
		}
	}
	return at
}

// chatRoomSay is a message said to the room: a person's on the right, as a prompt sits, an
// agent's on the left by its face.
func (s *Store) chatRoomSay(c *ui.Context, k Ink, ws *FleetWorkspace, e source.RoomLogEntry, width float32) ui.Element {
	var who *FleetAgent
	if e.From.TerminalID != "" {
		for i := range ws.Agents {
			if ws.Agents[i].ID == e.From.TerminalID {
				who = &ws.Agents[i]
			}
		}
	}
	person := e.From.TerminalID == ""
	row := ui.Row(c.Key(fmt.Sprintf("room-say-%d", e.ID))).Width(width).Gap(7).AlignItems(ui.End).Transition(slipIn)
	if person {
		row = row.Justify(ui.End)
	}
	row.Children(func() {
		if !person {
			s.slipFace(c, k, who, 24)
		}
		align := ui.Start
		if person {
			align = ui.End
		}
		ui.Column(c).Shrink(1).MinWidth(0).Gap(2).AlignItems(align).Children(func() {
			when := time.UnixMilli(int64(e.At)).Format("15:04")
			ui.Text(c, e.From.Name+" · "+when).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			if words := jsTrim(shownWords(e.Text)); words != "" {
				ui.Row(c).MaxWidth(max(1, width*0.78)).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2).Children(func() {
					ui.Text(c, words).FontSize(chatBubbleFontSize).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1)
				})
			}
			s.chatPictures(c, k, e.Text)
		})
		if person {
			s.slipFace(c, k, nil, 24)
		}
	})
	return row
}

// chatLine is one message of a prompt an @ brought (shared/room-log.ts · chatPrompt: "Name: words",
// a message a line, the @ last).
type chatLine struct{ name, text string }

// chatLinesOf splits such a prompt back into its messages, each its own bubble (owner 12-16:
// 「要把每句作为独立的气泡，而不是整合成一个prompt」). A line that names no one continues the
// message above it. nil when the prompt is not one: its first line names no one, or it holds a
// single message (words as they were written stay one bubble).
func chatLinesOf(text string, names []string) []chatLine { return chatLinesMin(text, names, 2) }

// chatLinesMin is THE ONE SPLITTER behind chatLinesOf (and its TypeScript twin, shared/room-log.ts ·
// chatLinesOf), nil under min messages. The sandbox room's ask is split by it too, min 1
// (p7_room_timeline.go · p7RoomBubbles): its lines are the same "name: words".
func chatLinesMin(text string, names []string, min int) []chatLine {
	sorted := slices.Clone(names)
	slices.SortFunc(sorted, func(a, b string) int { return len(b) - len(a) })
	var out []chatLine
	for _, line := range strings.Split(text, "\n") {
		who := ""
		for _, n := range sorted {
			if n != "" && strings.HasPrefix(line, n+": ") {
				who = n
				break
			}
		}
		switch {
		case who != "":
			out = append(out, chatLine{who, strings.TrimPrefix(line, who+": ")})
		case len(out) == 0:
			return nil
		default:
			out[len(out)-1].text += "\n" + line
		}
	}
	if len(out) < min {
		return nil
	}
	return out
}

// chatNames is who a prompt's lines may name: the owner ("You"), this room's agents, and the
// people who have said something in it.
func (s *Store) chatNames() []string {
	names := []string{"You"}
	if ws := s.openWorkspace(); ws != nil {
		for _, a := range ws.Agents {
			names = append(names, a.Name)
		}
	}
	for _, e := range s.room.entries {
		if e.From.TerminalID == "" && e.From.Name != "" && !slices.Contains(names, e.From.Name) {
			names = append(names, e.From.Name)
		}
	}
	return names
}

// slipPrompts is one prompt as the bubbles it shows: each message of an @'s chat its own, its
// sender's face beside it; any other prompt one bubble, as slipPrompt reads it.
func (s *Store) slipPrompts(a FleetAgent, p roundPrompt) []roundPrompt {
	p.text = strings.TrimSpace(withoutLegacyRoomBlock(p.text))
	lines := chatLinesOf(p.text, s.chatNames())
	if lines == nil {
		return []roundPrompt{s.slipPrompt(a, p)}
	}
	ws := s.openWorkspace()
	out := make([]roundPrompt, 0, len(lines))
	for _, l := range lines {
		rp := roundPrompt{text: strings.TrimSpace(l.text), at: p.at}
		if l.name != "You" {
			if ws != nil {
				for _, x := range ws.Agents {
					if x.Name == l.name {
						rp.from = x.ID
					}
				}
			}
			if rp.from == "" {
				rp.name = l.name
			}
		}
		if rp.text != "" {
			out = append(out, rp)
		}
	}
	return out
}

// chatPictures draws the pictures a message carries (a screenshot pasted or dropped in the box)
// as pictures, not as their paths; nothing when it carries none.
func (s *Store) chatPictures(c *ui.Context, k Ink, text string) {
	tokens := pictureTokens(text)
	if len(tokens) == 0 {
		return
	}
	ui.Row(c).Gap(6).Wrap().Children(func() {
		for _, t := range tokens {
			s.chatPicture(c, k, imagePathTokens([]rune(t))[0].path)
		}
	})
}

// chatPicture is one picture in the timeline, read once it is first painted (prompt_pictures.go).
func (s *Store) chatPicture(c *ui.Context, k Ink, p string) {
	ref := source.ImageRef{Path: p}
	key := imageRefKey(ref)
	pic := s.deep.pictures.get(key)
	name := path.Base(p)
	// Shown, the box is the picture's own shape: a phone's tall screenshot in a wide
	// box stood in grey bars inside a hairline (owner 12-17: 「截图图片有个奇怪的外框」).
	bw, bh := chatPictureBox(pic)
	thumb := ui.Box(c.Key("chat-pic-"+p)).Size(bw, bh).Shrink(0).Radius(k.R(8)).Clip().Label(name).Tooltip(name)
	if pic.state != picShown {
		thumb = thumb.Background(k.Card.Mix(k.Ink, 0.06)).InsetShadow(0, 0, 0, 1, k.Hair2)
	}
	thumb = thumb.Draw(func(*ui.Painter, ui.Rect) {
		if s.deep.pictures.claim(pic) {
			s.update(func() { s.loadPicture(key, ref) })
		}
	})
	thumb.Children(func() {
		switch pic.state {
		case picShown:
			ui.Image(c, pic.img).Fill().Fit(ui.Contain)
		case picMissing:
			ui.Text(c, name).Font(Mono).FontSize(10).TextColor(k.InkSoft).Wrap().TextAlign(ui.Center).
				Padding(4).Fill().Attach(ui.AnchorCenter, ui.AnchorCenter)
		default:
			steadyGap(c)
		}
	})
}

// chatPictureBox is the size a picture stands at in the timeline: its own shape,
// within chatPicMaxW×chatPicMaxH; the waiting box's until it is read.
func chatPictureBox(pic *picture) (float32, float32) {
	const waitW, waitH = 160, 110
	if pic == nil || pic.state != picShown || pic.w <= 0 || pic.h <= 0 {
		return waitW, waitH
	}
	scale := min(chatPicMaxW/pic.w, chatPicMaxH/pic.h, 1)
	return max(pic.w*scale, 24), max(pic.h*scale, 24)
}

// The most a picture takes in the timeline.
const chatPicMaxW, chatPicMaxH = 220, 200

// legacyRoomBlock is the block 0.8.74–0.8.77 put under an @'s words ("[room · …]" … "[/room]").
// Prompts sent then still sit in the agents' histories: their bubbles show the words alone.
var legacyRoomBlock = regexp.MustCompile(`(?s)\n*\[room · [^\n]*\].*?\n\[/room\]\s*$`)

func withoutLegacyRoomBlock(text string) string { return legacyRoomBlock.ReplaceAllString(text, "") }

// statusOfRow is an agent's state as the box's rows have it ("" when it is not among them).
func statusOfRow(rows []whoRow, id string) string {
	for _, r := range rows {
		if r.ID == id {
			return r.Status
		}
	}
	return ""
}

// roomFate is what an @ does to an agent in this state: a busy one gets it when it is free, an
// asleep one wakes, one waiting on a question alone has the words as its answer.
func roomFate(status string, alone bool) string {
	switch status {
	case "working":
		return "busy · queued"
	case "offline":
		return "asleep · wakes"
	case "waiting":
		if alone {
			return "answers its question"
		}
		return "waiting on you · queued"
	case "failed":
		return "stopped · restarts"
	}
	return ""
}

// roomHeardActivity reads aloud, with 🔊 on, the reply of each agent an @ went to as it finishes
// (owner 12-16 UX audit: spoken replies followed "the box's agent", which the room's box never
// has, so they never spoke). True when the room took the activity.
func (s *Store) roomHeardActivity(a Activity) bool {
	if !s.roomChatOn() {
		return false
	}
	was, waiting := s.roomAwait[a.TerminalID]
	if !waiting {
		return true
	}
	s.roomAwait[a.TerminalID] = a.Phase
	if a.Phase == "replied" && was != "replied" && was != "" && a.Reply != nil && jsTrim(*a.Reply) != "" {
		delete(s.roomAwait, a.TerminalID)
		if s.pr.voice.on {
			s.readAloud(s.agentName(a.TerminalID, s.promptRows()) + ": " + *a.Reply)
		}
	}
	return true
}

// roomSpokenAt makes dictation able to @: words that open with an agent's name ("Reviewer，看一下",
// "艾特 Reviewer 看一下", "at Reviewer …") address it, as "@Reviewer …".
func (s *Store) roomSpokenAt(words string) string {
	w := jsTrim(words)
	for _, lead := range []string{"艾特", "at ", "At ", "@"} {
		if strings.HasPrefix(w, lead) {
			w = jsTrim(strings.TrimPrefix(w, lead))
			break
		}
	}
	rows := slices.Clone(s.promptRows())
	slices.SortFunc(rows, func(a, b whoRow) int { return len(b.Name) - len(a.Name) })
	for _, r := range rows {
		if r.Name != "" && len(w) >= len(r.Name) && strings.EqualFold(w[:len(r.Name)], r.Name) && endsName(u16Of(w[len(r.Name):]), 0) {
			rest := strings.TrimLeft(w[len(r.Name):], " ,，、:：")
			return "@" + r.Name + " " + rest
		}
	}
	return words
}
