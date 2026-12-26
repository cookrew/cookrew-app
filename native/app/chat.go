package app

import (
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// An agent's transcript in its full view (TerminalOverlay.tsx ·
// TranscriptView, TranscriptRow.tsx, transcript-paper.css): its turns, your
// words on the right and the agent's on the left, each agent's stretch a
// bubble with what it ran folded above what it said; the newest at the
// foot, followed as it changes. "log" is the same record with the folds open.

// Looks are transcript-look.ts's: chat, log, live (the terminal).
const (
	LookChat = "chat"
	LookLog  = "log"
	LookLive = "live"
)

var lookLabel = map[string]string{LookChat: "CHAT", LookLog: "LOG", LookLive: "LIVE"}

func nextLook(l string) string {
	switch l {
	case LookChat:
		return LookLog
	case LookLog:
		return LookLive
	}
	return LookChat
}

// chatBody draws the transcript in the full view's body, w×h: the paged
// turns, the tag naming the turn in view, the translation's strip, and the
// line under a working turn (TerminalOverlay.tsx).
func (s *Store) chatBody(c *ui.Context, k Ink, a *FleetAgent, w, h float32) {
	m := s.chatOf(a.ID)
	var rooms map[int]p7RowRoom
	var before []source.RoomMessage
	if room := s.p7CardRoom(a.ID, a.Name); room != nil {
		rooms, before = p7RoomRowsOf(m.index, room.Messages, room.Room.Owner)
	}
	act := s.activityOf(*a)
	phase := a.Phase
	if act != nil {
		phase = act.Phase
	}
	status := phase == "thinking" || phase == "waiting"
	statusH := float32(0)
	if status {
		statusH = 31.5
	}
	strip := s.translationStrip(c, k, a.ID, w, false)
	ui.Box(c).Size(w, h).Background(k.Inner()).Children(func() {
		switch {
		case !m.loaded && len(m.blocks) == 0:
			ui.Text(c, "Reading the conversation…").Font(Mono).FontSize(12).Italic().TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
		case m.err != "":
			ui.Text(c, "The conversation cannot be read: "+m.err).Font(Mono).FontSize(12).TextColor(k.Muted).Wrap().MaxWidth(w-80).Attach(ui.AnchorCenter, ui.AnchorCenter)
		case len(m.blocks) == 0 && len(m.index) == 0 && len(before) == 0:
			if phase != "thinking" && s.p2FailureOf(a) == nil { // a failure says why instead (p2_failure.go)
				s.chatEmpty(c, k, w, h)
			}
		default:
			// The status floats over the record's foot and takes no room; the record
			// leaves 40 for it at its end (transcript-paper.css · .look-records > .ctx-transcript).
			view := h - strip
			s.applyTurnJump(m)
			s.settleChat(c, m, view)
			pad := s.geo().chatPad // .ctx-transcript: 16 in, 8 on a phone (full_phone.go)
			ui.Scroll(c).Absolute().Left(0).Top(strip).Size(w, view).TrackScroll(&m.scroll).Key("chat-scroll").
				Draw(func(p *ui.Painter, r ui.Rect) {
					m.mu.Lock()
					m.viewR = r
					m.mu.Unlock()
				}).Children(func() {
				// The record's words select and copy as the page's do (one selection over every
				// turn: a drag, a double or triple click, Cmd+C, the context menu's Copy); the
				// folds and buttons in it keep their clicks.
				ui.Column(c).Width(w).Padding(6, 0, 40, 0).Selectable().Children(func() {
					if len(before) > 0 {
						ui.Column(c.Key("room-before")).Width(w).Padding(14, pad, 10, pad).Gap(8).Children(func() {
							s.p4TranscriptRoomLines(c, k, a, w-2*pad, before)
						})
					}
					s.chatRows(c, k, a, m, w-2*pad, rooms)
				})
			})
			// The rail is the transcript's own box (.cr-ckpt-rail beside .ctx-transcript):
			// the status floats over its foot and takes none of it.
			s.checkpointTag(c, k, m, w, strip, view)
		}
		if strip > 0 {
			s.translationStrip(c, k, a.ID, w, true)
		}
		if status {
			s.chatStatus(c, k, a, act, phase, w, h-statusH)
		}
	})
}

// chatEmpty is a record look with nothing in it yet: say so, and the way to the terminal.
// p2OpenTerminal is the full view's .cr-btn.sm "Open terminal" (its status line's and its empty
// record's): 20 tall, 8 in, a 1px rule on the card, 8.5px mono capitals at .08em.
func (s *Store) p2OpenTerminal(c *ui.Context, k Ink, key string) ui.Element {
	return tapFeel(ui.Box(c).Height(20).Shrink(0).Padding(0, 8).Radius(k.R(5)).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, "OPEN TERMINAL").Font(Mono).FontSize(8.5).LetterSpacing(0.68).TextColor(k.Ink).NoWrap().Translate(0, -1) // MyGo's mono sits a pixel low
	}).Key(key).Label("Open terminal").OnClick(func() { s.look = LookLive }), k.Ink, k.R(5))
}

func (s *Store) chatEmpty(c *ui.Context, k Ink, w, h float32) {
	ui.Column(c).Absolute().Left(0).Top(0).Size(w, h).Gap(10).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		// full-views.css · .zv-fullview .chat-empty: the full view's serif, 13 on the body's 1.4.
		// Iowan sets a pixel low in MyGo, as the mono faces do.
		ui.Text(c, "No conversation yet.").Font(k.face()).FontSize(13).LineHeight(1.4).TextColor(k.Muted).Translate(0, -1)
		s.p2OpenTerminal(c, k, "chat-open-terminal")
	})
}

// chatTurn is one turn (TranscriptRow.tsx): your words, then each stretch of
// the agent's work and words, cut where you added words while it worked.
func (s *Store) chatTurn(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, b TraceBlock, w float32, last bool) {
	s.chatTurnRoom(c, k, a, m, b, w, last, p7RowRoom{})
}

func (s *Store) chatTurnRoom(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, b TraceBlock, w float32, last bool, room p7RowRoom) {
	if s.lookOf(a) == LookLog {
		s.p2LogTurn(c, k, a, m, b, w, last, room)
		return
	}
	turn := ui.Column(c).Width(w).Padding(14, 0, 10, 0).Gap(8)
	s.turnFlash(turn, k, a.ID, b.Ordinal)
	turn.Children(func() {
		tPrompt, tReply, translated := s.translatedFor(a.ID, b.Ordinal)
		g := s.geo()
		prompt := func(words string, marked bool) {
			ui.Row(c).Width(w).Padding(0, g.turnInset, 0, 0).Justify(ui.End).Children(func() {
				t := ui.Text(c, words).Font(k.bodyFace()).FontSize(g.promptSize).LineHeight(1.45).TextColor(k.Ink).Wrap().MaxWidth(g.chatPromptMax(w)).
					Padding(8, 12).Background(k.GoldSoft).Radius(k.R(16), k.R(16), k.R(4), k.R(16))
				if marked {
					// A translated body is marked in the margin (styles.css · [data-translated]).
					t.Padding(8, 12, 8, 18).BorderWidth(0, 0, 0, 2).BorderColor(k.SealText)
				}
				if g.phone {
					left := float32(12)
					if marked {
						left = 18 + 2
					}
					s.holdSaid(c, k, t, a.ID, "", "prompt-"+b.ID+"-"+words, words, false, saidPiece{el: t, left: left, top: 8, shape: func() (*ui.TextLayout, string) {
						return ui.ShapeText(words, ui.Font{Family: k.bodyFace(), Size: g.promptSize, LineHeight: 1.45}, g.chatPromptMax(w)-left-12), words
					}})
				}
			})
		}
		// A handover of loose words is its messages, one bubble each (loose_words.go).
		say := func(words string, marked bool) {
			parts := s.looseParts(a.ID, words)
			if parts == nil {
				prompt(words, marked)
				return
			}
			for _, part := range parts {
				prompt(part, marked)
			}
		}
		if isHarnessNotice(&b.Prompt) {
			ui.Text(c, noticeLine(b.Prompt)).Font(Mono).FontSize(11).Italic().TextColor(k.Muted).Width(w).TextAlign(ui.Center)
		} else {
			words := p4TranscriptPrompt(b.Prompt, tPrompt, room.Facts, room.Names)
			// A room turn: one bubble a line it carried (owner 12-16), the one that asked last.
			said := s.roomTurnSaid(a, b.Prompt, tPrompt, room, func(words, tag, username string) {
				p4RoomBubble(c, k, w, words, tag, username, false)
			})
			switch {
			case said:
			case room.Facts != nil:
				p4RoomPrompt(c, k, w, words, room.Facts, tPrompt != nil)
			default:
				say(words, tPrompt != nil)
			}
		}
		s.pictureStrip(c, k, a, picturesOfTurn(b, a.ID), w)
		legs := ChatLegsOf(b)
		closing := len(legs) - 1
		for i := len(legs) - 1; i >= 0; i-- {
			if legs[i].Fold.Answer != "" {
				closing = i
				break
			}
		}
		for i, leg := range legs {
			if leg.Words != nil {
				say(*leg.Words, false)
			}
			fold, mark := leg.Fold, false
			if translated && i == closing && tReply != nil {
				fold.Answer, mark = *tReply, true
			}
			s.agentLeg(c, k, a, m, &b, b.ID+"/"+itoa(i), fold, w, mark)
		}
		if last {
			for _, q := range b.Queued {
				prompt(q+"  · queued", false)
			}
		}
		s.p4TranscriptRoomLines(c, k, a, w, room.Lines)
	})
}

// agentLeg is the agent's side (TranscriptRow.tsx · AgentLeg): its face, and
// one bubble with what it ran, folded, and what it said.
func (s *Store) agentLeg(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, b *TraceBlock, key string, fold ChatFold, w float32, translated bool) {
	if len(fold.Steps) == 0 && fold.Answer == "" {
		return
	}
	unfolded := s.look == LookLog || m.open[key]
	g := s.geo()
	bubbleMax := g.chatBubbleMax(w)
	ui.Row(c).Width(w).Padding(0, 0, 0, g.turnInset).Gap(8).AlignItems(ui.Start).Children(func() {
		// A phone's head shows the face; its words stand without one (full_phone.go).
		if g.replyFace {
			k.facePlate(c, 30, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				Avatar(c, FaceOf(a.ID, a.Harness, "idle", a.Orch, "mini"), 22)
			})
		}
		// .ctx-chat-bubble: 9px 12px; the fold's line and the answer 8 + 6 apart.
		var pieces []saidPiece
		seen := func(p saidPiece) { pieces = append(pieces, p) }
		bubble := ui.Column(c).MaxWidth(bubbleMax).Padding(9, 12).Gap(14).Background(k.Paper).Border(1, k.Hair2).Radius(k.R(4), k.R(16), k.R(16), k.R(16))
		bubble.Children(func() {
			if len(fold.Steps) > 0 {
				// .ctx-process-toggle: 2px 8px 2px 4px, 11px/1.4, the ▸ 1.2em wide, what it does now 8 on.
				tapFeel(ui.Row(c).Padding(2, 8, 2, 4).Radius(k.R(6)).Gap(8).AlignItems(ui.Start).Children(func() {
					// MyGo's mono sits low: a phone lifts the fold's words to Chrome's line (measured on p6-phone-full).
					ui.Row(c).Translate(0, g.foldLift).Children(func() {
						arrow := "▸"
						if unfolded {
							arrow = "▾"
						}
						ui.Text(c, arrow).Font(Mono).FontSize(11).LineHeight(1.4).TextColor(k.Muted).Width(13.2).NoWrap()
						ui.Text(c, ChatFoldLabel(fold.Thoughts, fold.Tools)).Font(Mono).FontSize(11).LineHeight(1.4).LetterSpacing(0.22).TextColor(k.Muted).NoWrap()
					})
					if fold.Answer == "" {
						if now := LatestStepLine(fold.Steps); now != "" {
							ui.Text(c, now).Font(Mono).FontSize(11).LineHeight(1.4).LetterSpacing(0.22).TextColor(k.Muted).Opacity(0.8).SingleLine().MaxWidth(bubbleMax - 140)
						}
					}
				}).Key("fold-"+key).Label("Steps").OnClick(func() { m.open[key] = !m.open[key] }), k.Ink, k.R(6))
				if unfolded {
					s.stepsNote(c, k, m, b, bubbleMax-26)
					s.steps(c, k, fold.Steps, bubbleMax-26)
				}
			}
			if fold.Answer != "" && translated {
				ui.Box(c).Padding(0, 0, 0, 8).BorderWidth(0, 0, 0, 2).BorderColor(k.SealText).Children(func() {
					s.chatMarkdown(c, k, fold.Answer, bubbleMax-34, seen)
				})
			} else if fold.Answer != "" {
				s.chatMarkdown(c, k, fold.Answer, bubbleMax-24, seen)
			}
			if len(fold.After) > 0 {
				ui.Text(c, "▸ "+ChatFoldLabel(countKind(fold.After, "thought"), countKind(fold.After, "tool"))).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(k.Muted)
			}
		})
		if len(pieces) > 0 {
			s.holdSaid(c, k, bubble, a.ID, a.Name, "leg-"+key, fold.Answer, false, pieces...)
		}
	})
}

func countKind(steps []ChatStep, kind string) int {
	n := 0
	for _, s := range steps {
		if s.Kind == kind {
			n++
		}
	}
	return n
}

// steps is an opened fold (TranscriptRow.tsx · StepRow): thoughts, words between steps, calls and their results.
func (s *Store) steps(c *ui.Context, k Ink, steps []ChatStep, w float32) {
	ui.Column(c).Width(w).Gap(6).Children(func() {
		for _, st := range steps {
			switch st.Kind {
			case "thought":
				if st.Text == "" {
					continue // not read yet (chat_steps.go)
				}
				ui.Text(c, st.Text).Font(k.face()).FontSize(12.5).Italic().TextColor(k.Muted).Wrap().Width(w)
			case "said":
				Markdown(c, k, st.Text, w)
			default:
				ui.Column(c).Width(w).Gap(2).Children(func() {
					ui.RichText(c,
						ui.Span{Text: st.Call.Tool, Font: Mono, Size: 11.5, Weight: 600, Color: k.Seal},
						ui.Span{Text: "  " + st.Call.Args, Font: Mono, Size: 11.5, Color: k.InkSoft},
					).Wrap().Width(w)
					if st.Call.Result != "" {
						ui.Text(c, st.Call.Result).Font(Mono).FontSize(11).TextColor(k.Muted).Wrap().MaxLines(6).Width(w).Padding(0, 0, 0, 12)
					}
				})
			}
		}
	})
}

// chatStatus is the line under a working turn (TerminalOverlay.tsx · ChatStatus).
func (s *Store) chatStatus(c *ui.Context, k Ink, a *FleetAgent, act *Activity, phase string, w, y float32) {
	dot := k.SealText
	text := a.Name + " is working…"
	if phase == "waiting" {
		dot, text = k.Wait, a.Name+" needs you"
	} else if act != nil && act.Glance != nil && act.Glance.Status != nil && *act.Glance.Status != "" {
		text = *act.Glance.Status
	}
	tool := ""
	if act != nil && act.Glance != nil && len(act.Glance.Tools) > 0 {
		tool = act.Glance.Tools[len(act.Glance.Tools)-1]
	}
	// transcript-paper.css · .chat-status: 860 wide and centred; the chat look lets it run the width.
	left, sw := float32(0), w
	if s.lookOf(a) == LookLog && w > 860 {
		left, sw = (w-860)/2, 860
	}
	ui.Row(c).Absolute().Left(left).Top(y).Size(sw, 31.5).Padding(0, 12).Gap(8).AlignItems(ui.Center).Background(k.Card).Children(func() {
		ui.Box(c).Size(8, 8).Shrink(0).Radius(k.R(4)).Background(dot).Opacity(0.55)
		// A phone sets the line in the transcript's mono, the tool taking what is left (full_phone.go).
		face, toolMax := Sans, sw*0.5
		if s.geo().phone {
			face, toolMax = Mono, sw-24-16
		}
		ui.Text(c, text).Font(face).FontSize(12.5).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(min(120, sw*0.4))
		if tool != "" {
			ui.Text(c, tool).Font(Mono).FontSize(11).TextColor(k.Muted).SingleLine().MaxWidth(toolMax).Shrink(1).MinWidth(0)
		}
		if phase == "waiting" {
			ui.Box(c).Grow(1) // transcript-paper.css · .chat-status button: margin-left auto
			s.p2OpenTerminal(c, k, "chat-terminal")
		}
	})
}

var _ = time.Second
