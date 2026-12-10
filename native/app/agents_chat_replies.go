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
	prompts []roundPrompt
}

// chatReplyMost bounds how far back the unread replies are read: a ledger never read (an
// agent driven only by asks) would otherwise put its whole history in the feed.
const chatReplyMost = 20

// chatReplies is every reply since the last one read (owner 12-10: a cookrew ask's answer
// went missing once a monitor woke the agent for another turn — only that later turn showed).
// The last read checkpoint acknowledges the whole block before it.
func (s *Store) chatReplies(a FleetAgent, turn TurnView) []chatReply {
	if s.chatReadCurrent(a) {
		return nil
	}
	records := s.slipTurns(a)
	act := s.activityOf(a)
	live := act != nil && (act.Phase == "thinking" || act.Phase == "waiting")
	first := len(records)
	for first > 0 && records[first-1].SeenAt == nil {
		first--
	}
	first = max(first, len(records)-chatReplyMost)
	var replies []chatReply
	for i := first; i < len(records); i++ {
		r := records[i]
		// A session file can contain text before its last turn ends. Scraped records
		// have no UUID and are already complete when they enter the history.
		if i == len(records)-1 && turnRecordOpen(r) {
			continue
		}
		if reply := strings.TrimSpace(plainText(r.Reply)); reply != "" {
			replies = append(replies, chatReply{text: reply, at: r.EndedAt, prompts: s.chatReplyPrompt(a, r.Prompt, r.StartedAt)})
		}
	}
	if !live && (a.Phase == "replied" || len(records) == 0) {
		if reported, ok := s.chatReportedReply(a, act, turn, records); ok {
			replies = append(replies, reported)
		}
	}
	return replies
}

func (s *Store) chatReplyPrompt(a FleetAgent, text string, at float64) []roundPrompt {
	if !realPrompt(text) {
		return nil
	}
	return []roundPrompt{s.slipPrompt(a, roundPrompt{text: strings.TrimSpace(text), at: at})}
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
	return chatReply{text: text, prompts: s.chatReplyPrompt(a, prompt, started)}, true
}

const (
	chatReplyPreviewCount  = 3
	chatReplyFontSize      = 13.5
	chatReplyLineHeight    = 1.35
	chatReplyPreviewHeight = 4 * chatReplyFontSize * chatReplyLineHeight
	chatReplyPadY          = 7
)

// chatReplyBubbles draws the replies, the newest three until More (or a press on a cut reply)
// opens them all, as the agent card's words unfold. Every reply stands under the prompts that
// produced it, so the block reads as a back-and-forth; prompts draws the open round's, after them.
func (s *Store) chatReplyBubbles(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, replies []chatReply, width float32, prompts func()) {
	open := s.chatReplyOpen == a.ID
	hidden := 0
	if !open {
		hidden = max(0, len(replies)-chatReplyPreviewCount)
	}
	toggle := func() {
		s.chatReplyOpen = a.ID
		if open {
			s.chatReplyOpen = ""
		}
	}
	if s.chatReplyH == nil {
		s.chatReplyH = map[string]float32{}
	}
	overflow := hidden > 0
	for i := hidden; i < len(replies); i++ {
		r := replies[i]
		for _, p := range r.prompts {
			s.slipAsked(c, k, senderAgent(ws, p), p.text, width*0.8, false)
		}
		key := fmt.Sprintf("chat-reply-%s-%d", a.ID, i)
		bubble := ui.Box(c.Key(key)).AlignSelf(ui.Start).MaxWidth(width).Padding(chatReplyPadY, 10).
			Radius(k.R(10)).Background(k.Card).Shadow(0, 1, 3, 0, k.shadow(k.Shadow))
		if !open {
			bubble = bubble.MaxHeight(chatReplyPreviewHeight + 2*chatReplyPadY).Clip()
		}
		var text ui.Element
		bubble.Children(func() {
			text = ui.Text(c.Key(key+"-text"), r.text).FontSize(chatReplyFontSize).LineHeight(chatReplyLineHeight).
				TextColor(k.Ink).Wrap().Shrink(0)
		})
		// A height from the frame before: a new one is checked again on the next frame.
		h := text.LayoutBounds().H
		if was, ok := s.chatReplyH[key]; !ok || was != h {
			s.chatReplyH[key] = h
			c.Invalidate()
		}
		cut := h > chatReplyPreviewHeight+1
		overflow = overflow || cut
		if !open && cut {
			bubble.Label(fmt.Sprintf("Reply %d of %d from %s", i+1, len(replies), a.Name)).OnClick(toggle)
		}
	}
	prompts()
	if open && len(replies) > 0 {
		chatButton(c, k, "Less", toggle)
	} else if overflow {
		chatButton(c, k, "More", toggle)
	}
}
