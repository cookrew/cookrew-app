package app

import (
	"fmt"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// chatReply is one completed reply in the feed, the prompts that produced it (the owner's or an
// agent's, oldest first), and when its turn ended (epoch ms, 0 unknown).
type chatReply struct {
	text    string
	at      float64
	from    float64 // when its turn began
	turn    int
	prompts []roundPrompt
	failure *source.TurnFailure // why it failed; nil for a turn that did not
}

// chatReplyMost bounds how far back the unread replies are read: a ledger never read (an
// agent driven only by asks) would otherwise put its whole history in the feed.
const chatReplyMost = 20

// chatRoundRecords keeps just the current working round. A monitor or an
// appended prompt can add to that round, but only a new prompt after rest
// can clear the previous one. History views still read the complete ledger.
func (s *Store) chatRoundRecords(a FleetAgent, records []source.TurnRecord) []source.TurnRecord {
	if h := s.slips.heard[a.ID]; h != nil && h.roundKnown && h.roundStart > 0 {
		// The round's own record starts with the prompt that opened it; anything
		// that began or ended before that belongs to the span before.
		for i, r := range records {
			if r.StartedAt >= h.roundStart || r.EndedAt > h.roundStart {
				return records[i:]
			}
		}
		return nil
	}
	// After a reconnect, rebuild rounds from the ledger: a real prompt after
	// an answered one starts a round. Notifications neither close nor open one.
	turns, opened := 0, -1
	for i, r := range records {
		if !realPrompt(r.Prompt) {
			continue
		}
		if opened >= 0 && turns > 0 {
			turns, opened = 0, i
		}
		if opened < 0 {
			opened = i
		}
		if (i < len(records)-1 || !turnRecordOpen(r)) && strings.TrimSpace(r.Reply) != "" {
			turns++
		}
	}
	if opened > 0 {
		return records[opened:]
	}
	return records
}

// chatReplies is this round's unread replies. The last read checkpoint
// acknowledges the whole round before it.
func (s *Store) chatReplies(a FleetAgent, turn TurnView) []chatReply {
	if s.chatReadCurrent(a) {
		return nil
	}
	history := s.slipTurns(a)
	records := s.chatRoundRecords(a, history)
	act := s.activityOf(a)
	live := a.Phase == "thinking" || a.Phase == "waiting" ||
		act != nil && (act.Phase == "thinking" || act.Phase == "waiting")
	first := len(records)
	for first > 0 && !s.turnSeen(a, records[first-1]) {
		first--
	}
	first = max(first, len(records)-chatReplyMost)
	var replies []chatReply
	var pending []roundPrompt
	for i := first; i < len(records); i++ {
		r := records[i]
		// An open tail's partial words are not a finished answer.
		if i == len(records)-1 && turnRecordOpen(r) {
			continue
		}
		prompts := s.chatReplyPrompt(a, recordPrompt(r))
		// Words taken into this turn while it ran, after its own prompt (loose_inner_takes.go).
		prompts = append(prompts, s.looseTakenWithin(a.ID, r.StartedAt, r.EndedAt, r.Prompt)...)
		reply := strings.TrimSpace(plainText(r.Reply))
		if reply == "" {
			pending = append(pending, prompts...)
			continue
		}
		if len(prompts) > 0 {
			prompts = append(pending, prompts...)
			pending = nil
		}
		replies = append(replies, chatReply{text: reply, at: r.EndedAt, from: r.StartedAt, turn: r.Index, prompts: prompts, failure: failureOfRecord(r)})
	}
	if !live && (a.Phase == "replied" || len(history) == 0) {
		if reported, ok := s.chatReportedReply(a, act, turn, history); ok {
			replies = append(replies, reported)
		}
	}
	return replies
}

func (s *Store) chatReplyPrompt(a FleetAgent, p roundPrompt) []roundPrompt {
	if !realPrompt(p.text) {
		return nil
	}
	return s.loosePrompts(a, p)
}

// An activity report can lag the session history, especially after restart. Only
// use it to fill a missing reply, and pair it with the prompt from that same report.
func (s *Store) chatReportedReply(a FleetAgent, act *Activity, turn TurnView, records []source.TurnRecord) (chatReply, bool) {
	if turn.Latest == nil || turn.Latest.Tone != "done" {
		return chatReply{}, false
	}
	text := strings.TrimSpace(plainText(slipSaid(a, turn)))
	if text == "" {
		return chatReply{}, false
	}
	prompt, started := "", 0.0
	if act != nil {
		started = act.ReplyStartedAt
		if act.Prompt != nil {
			prompt = strings.TrimSpace(*act.Prompt)
		}
	}
	if len(records) > 0 {
		// An undated report could have been restored from an older checkpoint.
		if started <= 0 {
			return chatReply{}, false
		}
		last := len(records) - 1
		tail := records[last]
		if turnRecordOpen(tail) {
			if prompt != strings.TrimSpace(tail.Prompt) {
				return chatReply{}, false
			}
			last--
		}
		if last >= 0 && started <= records[last].EndedAt {
			return chatReply{}, false
		}
	}
	reply := chatReply{text: text, prompts: s.chatReplyPrompt(a, roundPrompt{text: prompt, at: started})}
	if act != nil {
		reply.failure = failureOfActivity(*act)
	}
	return reply, true
}

// Every unread reply stands under the prompts that produced it, each bubble folding and
// unfolding on its own More or a press on it (owner 12-11).
func (s *Store) chatReplyBubbles(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, replies []chatReply, width float32, prompts func()) {
	const padX = 10
	for i, r := range replies {
		for _, p := range r.prompts {
			s.chatPromptBubble(c, k, ws, a, p, width*0.8, false)
		}
		s.chatAnswerBubble(c, k, a, r, i, len(replies), width, padX)
	}
	prompts()
}

// chatAnswerBubble is one reply: its words, folded at four lines with "Show all · +N lines"
// inside it until a press on it opens them.
func (s *Store) chatAnswerBubble(c *ui.Context, k Ink, a FleetAgent, r chatReply, i, n int, width, padX float32) {
	id := chatBubbleKey{kind: chatAnswerBubble, turn: r.turn, at: r.at, text: r.text}
	state := s.chatBubble(c, a.ID, id)
	more := s.chatBubbleMore(c, chatAnswerBubble, r.text, width-2*padX)
	state.overflow = more > 0
	ui.Column(c.Key(id)).AlignSelf(ui.Start).MaxWidth(width).Gap(4).Children(func() {
		bubble := ui.Column(c).AlignSelf(ui.Start).MaxWidth(width).Gap(4).Padding(7, padX).
			Radius(k.R(10)).Background(k.Card).Shadow(0, 1, 3, 0, k.shadow(k.Shadow))
		if k.sorbet != nil {
			bubble.Radius(k.R(sorbetPanelR)).Padding(10, padX).InsetShadow(0, 0, 0, 1, k.Hair)
		}
		if state.overflow {
			tapFeel(bubble.Label(fmt.Sprintf("Reply %d of %d from %s", i+1, n, a.Name)).OnClick(state.toggle), k.Ink, k.R(10))
		}
		var text ui.Element
		bubble.Children(func() {
			s.chatFoldedWords(c, k, id, state, more, k.Card, func() {
				text = ui.Text(c.Key(chatBubbleKeyed("text", id)), r.text).FontSize(chatBubbleFontSize).
					LineHeight(chatAnswerLineH).TextColor(k.Ink).Wrap().Shrink(0).MaxWidth(max(1, width-2*padX))
				if k.sorbet != nil {
					text.Font(k.Face).FontSize(sorbetBody)
				}
				if state.overflow && !state.open {
					text.MaxLines(chatAnswerLines + 1).Ellipsis("")
				}
			})
		})
		s.holdSaid(c, k, bubble, a.ID, a.Name, chatSaidKey(id), r.text, true,
			chatSaidPiece(c, chatAnswerBubble, text, r.text, max(1, width-2*padX)))
		// Opened, its turn's own span; an earlier reply of the block, when it came (the newest is at the name).
		said := ""
		if state.open {
			said = chatSpan(r.from, r.at)
		} else if i < n-1 {
			said = chatWhen(r.at)
		}
		if said != "" {
			chatTimeText(c, k, said).Key(chatBubbleKeyed("time", id)).Padding(0, padX)
		}
		// Why the turn failed: said under the words, where a fold cannot hide it (turn_failure.go).
		if notice := replyNotice(r); notice != "" {
			ui.Text(c.Key(chatBubbleKeyed("credit", id)), notice).Font(Mono).FontSize(10.5).LineHeight(1.39).TextColor(k.Wait).
				Wrap().MaxWidth(width).Padding(0, padX).Label(notice)
		}
	})
}

// chatFoldFadeH is how tall a folded bubble's fade stands over its last words: its link on the
// last line, the line above fading into it (the 12-18 design, solid from halfway, so no hidden letter peeks beside the link).
const chatFoldFadeH = 38

// chatFoldedWords lays a bubble's words with its fold (owner 12-18: 用设计稿的文字渐隐效果).
// Folded, the words fade into the bubble's colour bg at their foot and "Show all · +N lines"
// stands on the fade, centred, over one line more than the fold keeps, so every line it counts
// is one hidden and the kept lines read whole; open, "Show less" follows the words. The fade lets presses
// through to the bubble, whose own press opens and folds it. The frame that opens it brings its
// link into sight, for on a phone the opened words run past the feed's foot.
func (s *Store) chatFoldedWords(c *ui.Context, k Ink, id chatBubbleKey, state chatBubbleState, more int, bg ui.Color, words func()) {
	if !state.overflow {
		words()
		return
	}
	if state.open {
		words()
		link := chatFoldLink(c, k, id, true, more, ui.Center)
		if s.chatTakeReveal(id) {
			link.ScrollIntoView()
		}
		return
	}
	ui.Column(c.Key(chatBubbleKeyed("chat-bubble-folded", id))).MinWidth(0).Padding(0, 0, 3, 0).Children(func() {
		words()
		ui.Row(c.Key(chatBubbleKeyed("chat-bubble-fade", id))).Absolute().Left(0).Right(0).Bottom(0).
			Height(chatFoldFadeH).PassThrough().AlignItems(ui.End).Justify(ui.Center).
			LinearGradient(ui.LinearGradient{Angle: 180, Stops: []ui.GradientStop{{Color: bg.Alpha(0), At: 0}, {Color: bg, At: 0.5}}}).
			Children(func() { chatFoldLink(c, k, id, false, more, ui.Center) })
	})
}

// chatPromptBubble is one prompt on the right of the feed, folded at six lines with "Show all ·
// +N lines" inside it until a press on it opens it.
func (s *Store) chatPromptBubble(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, p roundPrompt, maxW float32, queued bool) {
	const padX, padY = 11, 6
	from, person := s.promptSpeaker(ws, p)
	name := "You"
	switch {
	case from != nil:
		name = from.Name
	case person != "":
		name = person
	}
	id := chatBubbleKey{kind: chatPromptBubble, turn: p.part, at: p.at, text: promptKeyWords(p.text)}
	state := s.chatBubble(c, a.ID, id)
	more := 0
	if p.cut == nil {
		more = s.chatBubbleMore(c, chatPromptBubble, p.text, maxW-2*padX)
	}
	state.overflow = more > 0 || p.cut != nil
	row := ui.Row(c.Key(id)).Justify(ui.End).Gap(7).AlignItems(ui.End)
	if queued {
		row = row.Opacity(0.6)
	}
	// On a phone the owner's own words need no name and no face: one person holds it, as in any
	// messenger (owner 12-17 L260: every prompt carried "You" and a Y). Another agent's prompt keeps both.
	mine := from == nil && person == "" && s.stageW > 0 && s.stageW <= p6NarrowW
	row.Children(func() {
		ui.Column(c).AlignItems(ui.End).Gap(2).Children(func() {
			if k.sorbet != nil && p.part == 1 {
				ui.Row(c).MaxWidth(maxW).Margin(6, 0, 3, 0).Gap(5).AlignItems(ui.Center).Children(func() {
					brandSymbol(c, 17)
					ui.Text(c, "Prompt for @"+a.Name).Font(sorbetHeavy).FontSize(sorbetMeta).TextColor(k.Ink).SingleLine().Shrink(1)
				})
				if person != "" {
					ui.Text(c, name).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
				}
			} else if mine {
				steadyGap(c)
			} else {
				ui.Text(c, name).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			}
			bubble := ui.Column(c).MaxWidth(maxW).Gap(4).Padding(padY, padX).Radius(k.R(14)).
				Background(k.Paper2)
			if k.sorbet != nil {
				bubble.Background(k.sorbet.lilacA).Radius(k.R(sorbetPanelR)).Padding(9, padX)
				if queued {
					bubble.Background(k.sorbet.butterA)
				}
			}
			if state.overflow {
				tapFeel(bubble.Label("Prompt from "+name).OnClick(state.toggle), k.Ink, k.R(14))
			}
			fill := k.Paper2
			if k.sorbet != nil {
				fill = k.sorbet.lilacA
				if queued {
					fill = k.sorbet.butterA
				}
			}
			var text ui.Element
			bubble.Children(func() {
				k := k.onPastel()
				// The words never shape wider than the bubble's inside (owner 12-18 L302: a folded
				// prompt ran past the bubble's right edge on the S24 and the press clip cut it).
				inside := max(1, maxW-2*padX)
				s.chatFoldedWords(c, k, id, state, more, fill, func() {
					ui.Row(c).Gap(6).AlignItems(ui.Center).MinWidth(0).MaxWidth(inside).Children(func() {
						if queued {
							ui.Text(c, "QUEUED").Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.Muted).NoWrap()
						}
						text = ui.Text(c.Key(chatBubbleKeyed("text", id)), p.text).FontSize(chatBubbleFontSize).
							TextColor(k.Ink).Wrap().Shrink(1).MinWidth(0).MaxWidth(inside)
						if k.sorbet != nil {
							text.Font(k.Face).FontSize(sorbetBody).LineHeight(chatAnswerLineH).TextColor(k.sorbet.black)
						}
						if state.overflow && !state.open {
							text.MaxLines(chatPromptLines + 1).Ellipsis("")
						}
					})
					if p.cut != nil && state.open {
						s.promptRest(c, k, a.ID, p, id)
					}
				})
			})
			if !queued {
				said := name
				if from == nil && person == "" {
					said = "" // the person's own words
				}
				s.holdSaidOf(c, k, bubble, s.saidPrompt(a.ID, said, chatSaidKey(id), p), true,
					chatSaidPiece(c, chatPromptBubble, text, p.text, max(1, maxW-2*padX)))
			}
		})
		switch {
		case mine:
			steadyGap(c)
		case person != "":
			personBadge(c, k, person)
		default:
			s.slipFace(c, k, from, 24)
		}
	})
}

// promptSpeaker is who a prompt bubble is from: the agent that sent it, else the person ("" for
// the viewer's own words). In a room a prompt nobody signed is the owner's, typed at the agent
// (a member's words reach it as a handover or a room line, each naming its speaker).
func (s *Store) promptSpeaker(ws *FleetWorkspace, p roundPrompt) (*FleetAgent, string) {
	if from := senderAgent(ws, p); from != nil {
		return from, ""
	}
	person := p.who
	if person == "" && s.member != nil {
		person = s.member.owner
	}
	if person == s.looseWho() {
		person = ""
	}
	return nil, person
}

// personBadge is a person's face beside their words: their initials in a round (as a waiting word's).
func personBadge(c *ui.Context, k Ink, who string) {
	if k.sorbet != nil {
		ui.Box(c).Size(26, 26).Radius(k.R(13)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, consoleInitials(who)).Font(sorbetHeavy).FontSize(sorbetBadge).TextColor(k.OnSeal).NoWrap()
		})
		return
	}
	ui.Box(c).Size(24, 24).Radius(k.FaceR(12)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, consoleInitials(who)).Font(Mono).FontSize(9.5).FontWeight(700).TextColor(k.OnSeal).NoWrap()
	})
}
