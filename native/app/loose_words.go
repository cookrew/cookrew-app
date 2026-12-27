package app

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// LOOSE WORDS ON THE CHAT PAGE (owner 2026-12-17: 「把待办胶囊和输入框合并，active视图可以收到
// 用户的消息，用户消息会被下一个被@ metion到的agent接收，并入他的prompt，有种把用户消息吞进来的
// 感觉」). Words sent with no @ are no new agent here: they wait at the feed's foot. The next
// @ takes them all — its prompt is them, one a line, then the @'s own (main/loose-words.ts) —
// and they shrink away into that agent, whose message lights as it takes them. In its round
// they stand as the bubbles they were.
//
// THE SAME ON A PHONE, EACH LINE ITS SPEAKER'S (owner 12-18: 「统一desktop和mobile都为：发送消息到
// active看板，且都带发送人的userid…一句一发送一气泡框」): a phone keeps the Mac's pile too
// (source.Remote · /api/loose), so no @ is never a new agent; a new one is "@" → NEW AGENT
// (prompt_suggest.go). Each word carries who said it (looseWho), stands as its own bubble under
// that name, and reaches the agent as its own "who: words" line.
//
// A NEW AGENT TAKES THEM TOO (owner 12-18: 「new agent没把prompt消息收进来」): one made from the box
// ("@" → NEW AGENT) starts on the waiting words and then its own, as an @ would (makeNew · "loose").

// loosePile is the waiting words as this window last read them, and the ones being taken.
type loosePile struct {
	ws    string
	words []source.LooseWord
	taken []source.LooseTake
	acts  []source.LooseAct // who answered or stopped an agent, in a sandbox (room_turn_acts.go)
	// stopping: the agents whose Stop is on its way (room_turn_acts.go); their buttons wait.
	stopping map[string]bool
	at       time.Time
	busy     bool
	swallow  []looseSwallow
	// sending: words on their way to the pile, one at a time so they keep the order said.
	sending []looseSend
	adding  bool
	taking  string // agent receiving the pile; wait for its acknowledgement before the flight
	// gen counts this window's own changes to the pile: a read begun before one is stale.
	gen int
	// rects: each waiting bubble as the last frame drew it (window DIPs), where its ghost starts.
	rects map[int64]ui.Rect
}

type looseSend struct {
	ws, text, who string
	back          func()
	// takeBy: an @ that takes the pile, after the words before it are in.
	takeBy string
}

// looseSwallow is a word on its way into the agent that took it.
type looseSwallow struct {
	word source.LooseWord
	from time.Time
	// gulped: its ghost flies into the pill (gulp_pill.go); its bubble only keeps its place.
	gulped bool
}

const (
	looseEvery      = 2 * time.Second
	looseSwallowFor = 520 * time.Millisecond
	// loosePlaceholder says what the chat page's box does with words.
	// "@" picks an agent or a new one (prompt_suggest.go): the one way to choose on the desk and the phone.
	loosePlaceholder       = "Say something · @ an agent, or @ a new one"
	loosePlaceholderNarrow = "Say something, or @ someone"
	// In Sorbet the words are ideas.
	loosePlaceholderSorbet       = "Share an idea · @ an agent, or @ a new one"
	loosePlaceholderSorbetNarrow = "Share an idea or @ an agent"
)

// looseOn: the chat page is in front, its box speaks to no agent, and its machine keeps loose words.
func (s *Store) looseOn() bool {
	_, ok := s.src.(source.LooseBook)
	return ok && s.agentsChatOn()
}

// looseRefresh reads the pile, at most every looseEvery (force: now).
func (s *Store) looseRefresh(wsID string, force bool) {
	book, ok := s.src.(source.LooseBook)
	if !ok || wsID == "" {
		return
	}
	if s.loose.ws != wsID {
		s.loose = loosePile{ws: wsID}
	}
	if s.loose.taking != "" || s.loose.busy || (!force && time.Since(s.loose.at) < looseEvery) {
		return
	}
	s.loose.busy = true
	gen := s.loose.gen
	cardCall(s, func(ctx context.Context) (source.LoosePile, error) {
		return book.LooseList(ctx, wsID)
	}, func(pile source.LoosePile, err error) {
		if s.loose.ws != wsID {
			return
		}
		s.loose.busy, s.loose.at = false, time.Now()
		if gen != s.loose.gen {
			// Read before a word went in or out here: it would take that back. Read again soon.
			s.loose.at = time.Time{}
			return
		}
		if err == nil {
			s.loose.words, s.loose.taken, s.loose.acts = pile.Loose, pile.Taken, pile.Acts
		}
	})
}

// looseTakes is the chat page's send: words with no @ wait in the pile; an @ while words wait
// takes them in with its own. False: the send goes on as before (an @ with nothing waiting, an
// agent asking a question, words for the box's own agent).
func (s *Store) looseTakes(to string, plan sendPlan, text string, item *promptArtifact, arts []promptArtifact, rows []whoRow) bool {
	if to != "" || !s.looseOn() || s.pr.newPick {
		return false // "@" picked a new agent: its words make it (prompt_suggest.go)
	}
	ws := s.openWorkspace()
	d := s.promptDraft(to)
	back := func() {
		if *s.promptDraft(to) == "" {
			*s.promptDraft(to) = text
			s.pr.bufSet = false
		}
	}
	switch plan.Kind {
	case "new":
		*d = ""
		s.looseAdd(ws.ID, plan.Words, back)
		return true
	case "mention":
		// A room member's @Name always goes this way, waiting words or none: it prompts THAT agent
		// through the room's door, which checks the owner's collaboration (owner 12-20, L444).
		nothingWaits := len(s.loose.words)+len(s.loose.sending) == 0 && !s.loose.adding
		if nothingWaits && s.member == nil || s.liveMenu(plan.ID) != nil {
			return false
		}
		out, _ := saidAs(withItemRef(plan.Words, item, arts), plan.ID, arts, rows)
		if jsTrim(out) == "" {
			return false
		}
		*d = ""
		s.looseTake(plan.ID, jsTrim(out), back)
		return true
	}
	return false
}

// memberLoose is a room member's send on the chat page (an @Name prompts that agent, L444): the room's Active board as the owner has
// it (owner 12-20: 「我在active视图发的消息，其他被邀请用户收不到」). Words with no @ wait in the
// sandbox's pile under the member's user id, and an @ while words wait takes them in. False: the
// member's send goes on as before (an @ with nothing waiting, words for the box's own agent).
func (s *Store) memberLoose(to string, rows []whoRow) bool {
	if to != "" || !s.looseOn() || s.pr.newPick {
		return false
	}
	text := *s.promptDraft(to)
	arts, item := s.promptArtifacts(), s.attachedItem(to)
	plan := planSend(text, to, s.full, mentionIn(text, to, rows))
	return s.looseTakes(to, plan, text, item, arts, rows)
}

// looseMayDrop: the room's owner (or anyone at home) takes any waiting word back; a room member only their own.
func (s *Store) looseMayDrop(w source.LooseWord) bool {
	return s.loose.taking == "" && (s.member == nil || (w.Who != "" && w.Who == s.looseWho()))
}

// looseRefusal says why words did not go: for a room member, the room's own sentence for its
// refusal (agent_owner_only while the owner's collaboration is off, room_ended, …).
func (s *Store) looseRefusal(head string, err error) string {
	var he *api.HTTPError
	if s.member == nil || !errors.As(err, &he) {
		return refusedWith(head, err)
	}
	var said struct {
		Error string `json:"error"`
	}
	if json.Unmarshal([]byte(he.Body), &said) != nil || said.Error == "" {
		return head + err.Error()
	}
	return p7ChatErrorSentence(said.Error, s.member.owner)
}

// looseWho is who this box speaks as: the signed-in account's user id (its name when it has
// no id), "" signed out. Every word in the pile, and every line an agent takes, carries it.
func (s *Store) looseWho() string {
	if s.member != nil && s.member.me != nil {
		if me := s.member.me(); me != "" {
			return me
		}
	}
	if st := s.account.status; st.Username != "" {
		return st.Username
	} else if st.DisplayName != "" {
		return st.DisplayName
	}
	return ""
}

// looseAdd puts words in the pile, after any still on their way (two quick sends keep their
// order); back puts them in the box again when they did not go.
func (s *Store) looseAdd(wsID, text string, back func()) {
	if _, ok := s.src.(source.LooseBook); !ok {
		back()
		return
	}
	s.loose.sending = append(s.loose.sending, looseSend{ws: wsID, text: text, who: s.looseWho(), back: back})
	s.looseNext()
}

func (s *Store) looseNext() {
	book, ok := s.src.(source.LooseBook)
	if !ok || s.loose.taking != "" || s.loose.adding || len(s.loose.sending) == 0 {
		return
	}
	next := s.loose.sending[0]
	s.loose.sending = s.loose.sending[1:]
	if next.takeBy != "" {
		s.looseTakeNow(next.takeBy, next.text, next.who, next.back)
		return
	}
	s.loose.adding = true
	cardCall(s, func(ctx context.Context) (source.LooseWord, error) {
		return book.LooseAdd(ctx, next.ws, next.text, next.who)
	}, func(w source.LooseWord, err error) {
		s.loose.adding = false
		if err != nil {
			next.back()
			s.promptError(s.looseRefusal("Not said: ", err))
		} else if s.loose.ws == next.ws {
			s.loose.gen++
			s.loose.words = append(s.loose.words, w)
			s.chatScroll.Y = math.MaxFloat32
		}
		s.looseNext()
	})
}

// looseDrop takes one waiting message back out of the pile.
func (s *Store) looseDrop(id int64) {
	book, ok := s.src.(source.LooseBook)
	if !ok {
		return
	}
	wsID := s.loose.ws
	s.loose.gen++
	for i, w := range s.loose.words {
		if w.ID == id {
			s.loose.words = append(s.loose.words[:i:i], s.loose.words[i+1:]...)
			break
		}
	}
	cardCall(s, func(ctx context.Context) (struct{}, error) {
		return struct{}{}, book.LooseDrop(ctx, wsID, id)
	}, func(_ struct{}, err error) {
		if err != nil {
			s.promptError("Not taken out: " + err.Error())
			s.loose.at = time.Time{}
		}
	})
}

// looseTake hands the waiting words and the @'s to one agent, after any words still on their way
// to the pile. Keep the original bubbles until the machine accepts the handoff.
func (s *Store) looseTake(id, words string, back func()) {
	s.loose.sending = append(s.loose.sending, looseSend{text: words, who: s.looseWho(), back: back, takeBy: id})
	s.looseNext()
}

func (s *Store) looseTakeNow(id, words, who string, back func()) {
	book, ok := s.src.(source.LooseBook)
	if !ok {
		back()
		return
	}
	ws := s.loose.ws
	s.loose.taking = id
	s.loose.gen++ // ignore any list read started before this handoff
	s.noteInput(id)
	s.aheadStart(id, words) // its turn stands in the feed while the machine takes the words (ahead_turn.go)
	cardCall(s, func(ctx context.Context) (source.LooseTake, error) {
		return book.LooseTake(ctx, id, words, who)
	}, func(take source.LooseTake, err error) {
		if s.loose.ws != ws {
			return
		}
		s.loose.taking = ""
		defer s.looseNext()
		if err != nil {
			s.aheadOff(id, true)
			back()
			s.promptError(s.looseRefusal("Not sent: ", err))
			return
		}
		s.markSent(id, words)
		s.looseSwallowInto(id, shownWords(words))
		s.loose.taken = append(s.loose.taken, take)
		if take.Queued {
			// Not in yet: the agent is busy or its box holds someone's words (QA 0.8.207 saw a member's
			// @ look sent while it waited unseen).
			s.leaveToast(s.agentName(id, s.promptRows()), "busy now · gets it when free")
		} else if len(take.Texts) <= 1 {
			s.leaveToast(s.agentName(id, s.promptRows()), shownWords(words)) // an @ with nothing waiting (a room member's)
		} else {
			s.leaveToast(s.agentName(id, s.promptRows()), "received "+ideaCount(len(take.Texts)-1)+" as a prompt")
		}
	})
}

// looseSwallowInto: the waiting words leave the foot, drawn into the pill at the box's left as it
// gulps them for the agent that took them (an @, or a new agent made from the box, which main gave
// them to), own (the box's words) last; its message lights once they are in (gulp_pill.go). The
// pile is read again soon, for the handover's record.
func (s *Store) looseSwallowInto(id, own string) {
	ghosts := make([]gulpGhost, 0, len(s.loose.words))
	for _, w := range s.loose.words {
		if r, ok := s.loose.rects[w.ID]; ok && r.W > 0 {
			ghosts = append(ghosts, gulpGhost{text: w.Text, from: r})
		}
	}
	land := s.gulpInto(id, ghosts, own)
	if len(s.loose.words) == 0 {
		return
	}
	now := time.Now()
	for _, w := range s.loose.words {
		s.loose.swallow = append(s.loose.swallow, looseSwallow{word: w, from: now, gulped: land > 0})
	}
	s.loose.words = nil
	s.loose.gen++
	s.loose.at = time.Time{}
	lit := looseSwallowFor
	if land > 0 {
		lit = land + gulpArrives()
	}
	s.wakeAfter(lit)
	s.chatLater(lit, func() {
		s.slips.jump, s.slips.flash = id, id
		s.chatFlashUntil = time.Now().Add(1200 * time.Millisecond)
		s.wakeAfter(1200 * time.Millisecond)
	})
}

// looseFeed is the foot of the feed: the words waiting for an @, yours, on the right, and the
// ones being taken, shrinking away.
func (s *Store) looseFeed(c *ui.Context, k Ink, width float32) {
	now := time.Now()
	live := s.loose.swallow[:0]
	for _, w := range s.loose.swallow {
		if now.Sub(w.from) < looseSwallowFor {
			live = append(live, w)
		}
	}
	s.loose.swallow = live
	if len(s.loose.words) == 0 && len(live) == 0 {
		return
	}
	ui.Column(c.Key("loose-words")).Width(width).Gap(6).AlignItems(ui.End).Children(func() {
		for _, sw := range live {
			if c.Preferences().ReduceMotion {
				continue
			}
			if sw.gulped {
				s.looseBubble(c, k, sw.word, width, false).Opacity(0)
				continue
			}
			t := float32(min(1, float64(now.Sub(sw.from))/float64(looseSwallowFor)))
			ease := t * t
			s.looseBubble(c, k, sw.word, width, false).Opacity(1-ease).Scale(1-0.45*ease, 1-0.45*ease).Translate(-width*0.25*ease, -90*ease)
			c.AnimationFrame()
		}
		for _, w := range s.loose.words {
			s.looseBubble(c, k, w, width, s.looseMayDrop(w)).Transition(slipIn)
		}
		if len(s.loose.words) > 0 && !(k.sorbet != nil && s.pr.trayUp) {
			line := "Waiting for an @ · the next agent you @ takes these in"
			if k.sorbet != nil {
				line = "@ an agent to send " + ideaCount(len(s.loose.words)) + " together"
			}
			if s.loose.taking != "" {
				line = "Sending to " + s.agentName(s.loose.taking, s.promptRows()) + "…"
			}
			hint := ui.Text(c, line).Font(k.metaFace()).FontSize(10.5).TextColor(k.Muted).Wrap().MaxWidth(width).Key("loose-caption")
			if k.sorbet != nil {
				hint.FontSize(sorbetMeta).FontWeight(600)
			}
		}
	})
}

// looseBubble is one waiting message: your words in a bubble, its time over it, and × to take it back.
func (s *Store) looseBubble(c *ui.Context, k Ink, w source.LooseWord, width float32, droppable bool) ui.Element {
	key := "loose-" + strconv.FormatInt(w.ID, 10)
	if !droppable {
		key += "-going"
	}
	row := ui.Row(c.Key(key)).Gap(6).AlignItems(ui.End).Justify(ui.End)
	row.Children(func() {
		ui.Column(c).AlignItems(ui.End).Gap(2).Shrink(1).MinWidth(0).Children(func() {
			ui.Text(c, looseSpeaker(w.Who)+" · "+chatStamp(chatTime(float64(w.At)))).Font(k.metaFace()).FontSize(12).TextColor(k.Muted).SingleLine().MaxWidth(width * .78)
			bubble := ui.Row(c).MaxWidth(max(1, width*0.78)).Padding(6, 11).Gap(8).Radius(k.R(14)).Background(k.Paper2).
				AlignItems(ui.Center)
			if droppable {
				if s.loose.rects == nil {
					s.loose.rects = map[int64]ui.Rect{}
				}
				s.loose.rects[w.ID] = bubble.Bounds()
			}
			if k.sorbet != nil {
				bubble.Background(k.sorbet.butterA).Radius(k.R(sorbetPanelR)).Padding(9, 12)
			} else {
				bubble.InsetShadow(0, 0, 0, 1, k.Hair2)
			}
			bubble.Children(func() {
				k := k.onPastel()
				text := ui.Text(c, w.Text).FontSize(chatBubbleFontSize).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1).MinWidth(0) // a word longer than the bubble breaks inside it
				if k.sorbet != nil {
					text.FontSize(sorbetBody).LineHeight(1.35).TextColor(k.sorbet.black)
				}
				if droppable {
					tapFeel(ui.Box(c).Size(18, 18).Shrink(0).Radius(k.R(9)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
						ui.Text(c, "×").Font(Mono).FontSize(12).TextColor(k.Muted).PassThrough()
					}).Key(key+"-x").Label("Take back: "+oneLine(w.Text)).Tooltip("Take it back").OnClick(func() { s.looseDrop(w.ID) }), k.Ink, k.R(9))
				}
			})
		})
		if k.sorbet != nil && strings.TrimSpace(w.Who) != "" {
			personBadge(c, k, w.Who)
		} else {
			s.slipFace(c, k, nil, 24)
		}
	})
	return row
}

// looseSpeaker is a waiting word's head: who said it, "You" when nobody was known.
func looseSpeaker(who string) string {
	if who == "" {
		return "You"
	}
	return who
}

// loosePreview says over the box what Enter will do with the words: wait for an @, or go to the
// agent they @ together with what waits.
func (s *Store) loosePreview(words string, rows []whoRow) string {
	if jsTrim(words) == "" {
		return ""
	}
	n := len(s.loose.words)
	if m := mentionIn(words, "", rows); m != nil {
		if n == 0 {
			return ""
		}
		if s.liveMenu(m.ID) != nil {
			return ""
		}
		return s.agentName(m.ID, rows) + " will receive " + ideaCount(n) + " with this prompt"
	}
	return looseSaves
}

// looseSaves is what the box says of words with no @; a phone's box has room for looseSavesShort.
const (
	looseSaves      = "Save here, or start with @ to pick an agent"
	looseSavesShort = "Save here, or @ an agent"
)

// loosePreviewWords is says as the line may say it, longest first.
func loosePreviewWords(says string) []string {
	if says == looseSaves {
		return []string{looseSaves, looseSavesShort}
	}
	return []string{says}
}

func ideaCount(n int) string {
	if n == 1 {
		return "1 idea"
	}
	return strconv.Itoa(n) + " ideas"
}

// loosePrompts is a round's prompt as the bubbles it was: one a message when it is a handover of
// loose words (its lines are what was taken, the @'s last); else one bubble, as slipPrompt reads it.
func (s *Store) loosePrompts(a FleetAgent, p roundPrompt) []roundPrompt {
	if lines := s.looseLines(a.ID, p.text); lines != nil {
		return speakerPrompts(lines, p.at)
	}
	sp := s.slipPrompt(a, p)
	if sp.from == "" && sp.name == "" && sp.cut == nil {
		// A room's ask of its agent: "who: words" a line, on the room's people (room_lines.go).
		if lines := s.roomPromptLines(sp.text); lines != nil {
			return speakerPrompts(lines, p.at)
		}
	}
	return []roundPrompt{sp}
}

// looseLine is one message of a handover: its words, and who said them ("" when nobody was known).
type looseLine struct{ text, who string }

// speakerPrompts is a handover's messages as prompt bubbles: one message is a prompt of its own,
// more are the parts of one.
func speakerPrompts(lines []looseLine, at float64) []roundPrompt {
	if len(lines) == 1 {
		return []roundPrompt{{text: lines[0].text, at: at, who: lines[0].who}}
	}
	out := make([]roundPrompt, len(lines))
	for i, l := range lines {
		out[i] = roundPrompt{text: l.text, at: at, part: i + 1, who: l.who}
	}
	return out
}

// looseParts is the messages a prompt was made of, each as the agent read it ("who: words"),
// when it was a handover of more than one to this agent (nil else).
func (s *Store) looseParts(id, text string) []string {
	lines := s.looseLines(id, text)
	if len(lines) < 2 {
		return nil
	}
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = l.text
		if l.who != "" {
			out[i] = l.who + ": " + l.text
		}
	}
	return out
}

// looseLines is the messages a prompt was made of, when it was a handover to this agent: each its
// words and its speaker. A handover of one counts (a room member's @ with nothing waiting). nil else.
func (s *Store) looseLines(id, text string) []looseLine {
	got := looseNorm(text)
	if got == "" {
		return nil
	}
	for i := len(s.loose.taken) - 1; i >= 0; i-- {
		t := s.loose.taken[i]
		if t.TerminalID != id || takeSaid(t) != got {
			continue
		}
		lines := make([]looseLine, 0, len(t.Texts))
		for j := range t.Texts {
			words := looseNorm(t.Texts[j])
			if words == "" {
				continue
			}
			who := ""
			if j < len(t.Who) {
				who = t.Who[j]
			}
			lines = append(lines, looseLine{text: words, who: who})
		}
		return lines
	}
	return nil
}

func looseNorm(t string) string { return strings.TrimSpace(strings.ReplaceAll(t, "\r\n", "\n")) }

// takeSaid is a handover as the agent read it: a message a line, "who: words"
// (main/loose-words.ts · takenPrompt). "" when it holds none.
func takeSaid(t source.LooseTake) string {
	said := make([]string, 0, len(t.Texts))
	for j := range t.Texts {
		if looseNorm(t.Texts[j]) != "" {
			said = append(said, looseNorm(t.Line(j)))
		}
	}
	return strings.Join(said, "\n")
}

// roomPromptLines is a prompt of "who: words" lines split on the room's people (a room's ask of its
// agent, shared/room.ts · roomPromptLine); nil at home, or when its first line names nobody. names
// are more of the room's people (a shared card's, from its room's messages).
func (s *Store) roomPromptLines(text string, names ...string) []looseLine {
	people := append(s.roomPeople(), names...)
	if len(people) == 0 {
		return nil
	}
	split := chatLinesMin(strings.TrimSpace(text), people, 1)
	if split == nil {
		return nil
	}
	out := make([]looseLine, len(split))
	for i, l := range split {
		out[i] = looseLine{text: strings.TrimSpace(l.text), who: l.name}
	}
	return out
}

// roomPeople is who may have said a prompt in this room: its owner, this viewer, and everyone the
// pile and the agents' makers name. nil at home, where every prompt is the one person's.
func (s *Store) roomPeople() []string {
	seen := map[string]bool{}
	var out []string
	add := func(n string) {
		if n = strings.TrimSpace(n); n != "" && !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	for _, w := range s.loose.words {
		add(w.Who)
	}
	for _, t := range s.loose.taken {
		for _, w := range t.Who {
			add(w)
		}
	}
	if ws := s.openWorkspace(); ws != nil {
		for _, a := range ws.Agents {
			add(a.MadeBy)
		}
	}
	if s.member == nil && len(out) == 0 {
		return nil
	}
	if s.member != nil {
		add(s.member.owner)
	}
	add(s.looseWho())
	return out
}
