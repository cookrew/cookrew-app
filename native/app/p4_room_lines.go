package app

import (
	"fmt"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P4 · room-chat/RoomLines.tsx (dev 0.6.109, Room UX v5): the room's lines in a
// card's chat. A member's words are the app's own prompt bubble (.ctx-block-prompt)
// with who said it on its small line (.cr-room-tag: their initial avatar and
// @name); the agent's words, where no turn holds them, are its own bubble, as a
// turn's reply is drawn. The avatar is P7's (p7RoomAvatar, .cr-acct-avatar).

// p4RoomTag is RoomTag: 16's avatar, 5 after it, the words; 2 under it.
func p4RoomTag(c *ui.Context, k Ink, text, username string) ui.Element {
	return ui.Row(c).Gap(5).AlignItems(ui.Center).Margin(0, 0, 2, 0).Children(func() {
		if username != "" {
			p7RoomAvatar(c, k, username, 16, false, false)
		}
		ui.Text(c, text).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(k.SealText)
	})
}

// p4RoomLines is RoomLines: each line where it was said. face draws the agent's
// avatar in its own line (the card's face), nil for a member's view that has none.
func (s *Store) p4RoomLines(c *ui.Context, k Ink, w float32, lines []source.RoomMessage, face func() ui.Element) {
	for _, one := range lines {
		if one.Author.Role == "agent" {
			// .ctx-chat-agent: its face (30, a disc even with none in this view), 8, the bubble.
			ui.Row(c).Width(w).AlignItems(ui.Start).Gap(8).Children(func() {
				if face != nil {
					face()
				} else {
					ui.Box(c).Size(30, 30).Radius(k.R(15)).Background(k.Paper).Border(1, k.Hair2)
				}
				// .ctx-chat-agent is at most 92% across; .ctx-chat-bubble 9/12, its words 12 in.
				bubble := w*0.92 - 38
				ui.Column(c).MaxWidth(bubble).Padding(9, 12).Gap(14).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(4), k.R(16), k.R(16), k.R(16)).Children(func() {
					p4RoomWords(c, k, one.Text, bubble-24)
				})
			})
			continue
		}
		// A member's: the prompt bubble, its tag over the words.
		ui.Row(c).Width(w).Justify(ui.End).Children(func() {
			ui.Column(c).MaxWidth(w*0.8).Padding(8, 12).Background(k.GoldSoft).Radius(k.R(16), k.R(16), k.R(4), k.R(16)).Children(func() {
				p4RoomTag(c, k, "@"+one.Author.Username, one.Author.Username)
				// 13.5 on Chrome's baseline (p1TextLift): MyGo puts it a pixel low.
				p1BodyLift(ui.Text(c, one.Text).Font(k.bodyFace()).FontSize(13.5).FixedLineHeight(13.5*1.45).TextColor(k.Ink).Wrap(), 13.5, 13.5*1.45)
			})
		})
	}
}

// p4RoomPrompt is TranscriptRow.tsx's prompt bubble with the room's tag over
// it: who asked ('@mira asked'), the avatar beside it, then the words.
func p4RoomPrompt(c *ui.Context, k Ink, w float32, words string, facts *p7TurnRoomFacts, marked bool) {
	p4RoomBubble(c, k, w, words, facts.Tag, "", marked)
}

// p4RoomBubble is one prompt bubble on a shared card: its tag (and the sender's avatar) over the words.
func p4RoomBubble(c *ui.Context, k Ink, w float32, words, tag, username string, marked bool) {
	ui.Row(c).Width(w).Padding(0, 4, 0, 0).Justify(ui.End).Children(func() {
		ui.Column(c).MaxWidth(w*0.62).Padding(8, 12).Background(k.GoldSoft).Radius(k.R(16), k.R(16), k.R(4), k.R(16)).Children(func() {
			p4RoomTag(c, k, tag, username)
			t := p1BodyLift(ui.Text(c, words).Font(k.bodyFace()).FontSize(13.5).FixedLineHeight(13.5*1.45).TextColor(k.Ink).Wrap(), 13.5, 13.5*1.45)
			if marked {
				t.Padding(0, 0, 0, 6).BorderWidth(0, 0, 0, 2).BorderColor(k.SealText)
			}
		})
	})
}

// p4RoomSaid is a room turn's prompt as TranscriptRow.tsx draws it (owner 12-16:
// 「要把每句作为独立的气泡」): each line it carried its own bubble, its sender's
// tag on it, the one that asked last with who asked. False when the turn is not the
// room's, or is shown translated: the caller draws its one bubble.
func p4RoomSaid(prompt string, translated *string, facts *p7TurnRoomFacts, names []string, draw func(words, tag, username string)) bool {
	if translated != nil {
		return false
	}
	bubbles := p7RoomBubbles(prompt, facts, names)
	if len(bubbles) == 0 {
		return false
	}
	for i, b := range bubbles {
		tag := ""
		if b.Username != "" {
			tag = "@" + b.Username
		}
		if i == len(bubbles)-1 {
			tag = facts.Tag
		}
		words := b.Text
		if words == "" {
			words = "(empty prompt)"
		}
		draw(words, tag, b.Username)
	}
	return true
}

func p4TranscriptPrompt(prompt string, translated *string, facts *p7TurnRoomFacts, names []string) string {
	if translated != nil {
		prompt = *translated
	} else if facts != nil {
		prompt = p7ShownRoomPrompt(prompt, facts, names)
	}
	if prompt == "" {
		return "(empty prompt)"
	}
	return prompt
}

func (s *Store) p4TranscriptRoomLines(c *ui.Context, k Ink, a *FleetAgent, w float32, lines []source.RoomMessage) {
	if s.lookOf(a) == LookLog {
		for _, msg := range lines {
			ui.Column(c.Key("room-line-" + fmt.Sprint(msg.ID))).Width(w).Children(func() {
				if msg.Author.Role != "agent" {
					p4RoomTag(c, k, "@"+msg.Author.Username, msg.Author.Username)
				}
				markdownIn(c, k, msg.Text, w, k.face(), k.face(), 1.45, true)
			})
		}
		return
	}
	s.p4RoomLines(c, k, w, lines, func() ui.Element {
		return ui.Box(c).Size(30, 30).Radius(k.R(15)).Background(k.Paper).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Avatar(c, FaceOf(a.ID, a.Harness, "idle", a.Orch, "mini"), 22)
		})
	})
}

// p4RoomWords is the room line's words as a card's chat sets them: the app's own
// markdown, in the bubble's body face (transcript-paper.css · .look-chat
// .ctx-chat-bubble .ctx-block-reply; k.bodyFace()), where Markdown's paragraphs
// are the display face. A block that is not a paragraph is left to Markdown.
func p4RoomWords(c *ui.Context, k Ink, src string, w float32) {
	blocks := ParseMarkdown(src)
	for _, b := range blocks {
		if b.Type != "paragraph" {
			Markdown(c, k, src, w)
			return
		}
	}
	ui.Column(c).MaxWidth(w).Children(func() {
		for i, b := range blocks {
			gap := float32(0)
			if i > 0 {
				_, gap = mdMargins(b)
			}
			p1BodyLift(mdInlineText(c, k, deskType, b.Children, k.bodyFace(), 400, false, k.Ink).Font(k.bodyFace()).FontSize(mdSize).
				FixedLineHeight(mdSize*1.45).Wrap().MaxWidth(w), mdSize, mdSize*1.45).Margin(gap, 0, 0, 0)
		}
	})
}
