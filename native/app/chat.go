package app

import (
	"context"
	"encoding/json"
	"math"
	"sort"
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

// chatTurns is how many turns the chat reads at first (the rest page in on scroll, not ported yet).
const chatTurns = 30

type chatModel struct {
	id     string
	blocks []TraceBlock // by ordinal
	final  bool         // the newest turn has ended
	loaded bool
	err    string
	cancel context.CancelFunc
	scroll ui.ScrollState
	stuck  bool            // at the foot: new turns keep it there
	open   map[string]bool // folds opened by a press, by block id and leg
}

type streamTail struct {
	Block *TraceBlock `json:"block"`
	Final bool        `json:"final"`
}

// chatOf is the full view's transcript, read on first sight.
func (s *Store) chatOf(id string) *chatModel {
	if s.chat != nil && s.chat.id == id {
		return s.chat
	}
	if s.chat != nil {
		s.chat.cancel()
	}
	ctx, cancel := context.WithCancel(s.ctx)
	m := &chatModel{id: id, cancel: cancel, stuck: true, open: map[string]bool{}}
	m.scroll.Y = math.MaxFloat32
	s.chat = m
	src := s.src
	go func() {
		raw, err := src.StreamOpen(ctx, id)
		var open struct {
			Tail *streamTail `json:"tail"`
		}
		if err == nil {
			err = json.Unmarshal(raw, &open)
		}
		var page struct {
			Blocks []TraceBlock `json:"blocks"`
		}
		if err == nil {
			raw, err = src.StreamBlocks(ctx, id, source.Cursor{Limit: chatTurns})
			if err == nil {
				err = json.Unmarshal(raw, &page)
			}
		}
		s.update(func() {
			if ctx.Err() != nil {
				return
			}
			m.loaded = true
			if err != nil {
				m.err = err.Error()
				return
			}
			for _, b := range page.Blocks {
				m.put(b)
			}
			if open.Tail != nil && open.Tail.Block != nil {
				m.put(*open.Tail.Block)
				m.final = open.Tail.Final
			}
		})
		src.FollowTail(ctx, id, func(raw json.RawMessage) {
			var t streamTail
			if json.Unmarshal(raw, &t) != nil || t.Block == nil {
				return
			}
			s.update(func() {
				if ctx.Err() == nil {
					m.put(*t.Block)
					m.final = t.Final
				}
			})
		})
	}()
	return m
}

// put takes a turn: a new one in its place, a known one replaced.
func (m *chatModel) put(b TraceBlock) {
	for i := range m.blocks {
		if m.blocks[i].ID == b.ID {
			m.blocks[i] = b
			return
		}
	}
	m.blocks = append(m.blocks, b)
	sort.SliceStable(m.blocks, func(i, j int) bool { return m.blocks[i].Ordinal < m.blocks[j].Ordinal })
	if m.stuck {
		m.scroll.Y = math.MaxFloat32
	}
}

// chatBody draws the transcript in the full view's body, w×h.
func (s *Store) chatBody(c *ui.Context, k Ink, a *FleetAgent, w, h float32) {
	m := s.chatOf(a.ID)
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
	ui.Box(c).Size(w, h).Background(k.Card).Children(func() {
		switch {
		case !m.loaded:
			ui.Text(c, "Reading the conversation…").Font(Mono).FontSize(12).Italic().TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
		case m.err != "":
			ui.Text(c, "The conversation cannot be read: "+m.err).Font(Mono).FontSize(12).TextColor(k.Muted).Wrap().MaxWidth(w-80).Attach(ui.AnchorCenter, ui.AnchorCenter)
		case len(m.blocks) == 0:
			ui.Text(c, "No conversation yet").Font(Serif).FontSize(14).Italic().TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
		default:
			ui.Scroll(c).Absolute().Left(0).Top(0).Size(w, h-statusH).TrackScroll(&m.scroll).Key("chat-scroll").Children(func() {
				ui.Column(c).Width(w).Padding(0, 16, 0, 16).Children(func() {
					for i, b := range m.blocks {
						if i == len(m.blocks)-1 && !m.final {
							f := false
							b.Final = &f
						} else {
							t := true
							b.Final = &t
						}
						s.chatTurn(c, k, a, m, b, w-32, i == len(m.blocks)-1)
					}
				})
			})
			// Read away from the foot, the chat stays where it was read.
			m.stuck = m.scroll.MaxY == 0 || m.scroll.Y >= m.scroll.MaxY-4
		}
		if status {
			s.chatStatus(c, k, a, act, phase, w, h-statusH)
		}
	})
}

// chatTurn is one turn (TranscriptRow.tsx): your words, then each stretch of
// the agent's work and words, cut where you added words while it worked.
func (s *Store) chatTurn(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, b TraceBlock, w float32, last bool) {
	ui.Column(c).Width(w).Padding(14, 0, 10, 0).Gap(8).Children(func() {
		prompt := func(words string) {
			ui.Row(c).Width(w).Padding(0, 4, 0, 0).Justify(ui.End).Children(func() {
				ui.Text(c, words).Font(Sans).FontSize(13.5).LineHeight(1.45).TextColor(k.Ink).Wrap().MaxWidth(w*0.62).
					Padding(8, 12).Background(k.GoldSoft).Radius(16, 16, 4, 16)
			})
		}
		if isHarnessNotice(&b.Prompt) {
			ui.Text(c, noticeLine(b.Prompt)).Font(Mono).FontSize(11).Italic().TextColor(k.Muted).Width(w).TextAlign(ui.Center)
		} else if b.Prompt != "" {
			prompt(b.Prompt)
		} else {
			prompt("(empty prompt)")
		}
		for i, leg := range ChatLegsOf(b) {
			if leg.Words != nil {
				prompt(*leg.Words)
			}
			s.agentLeg(c, k, a, m, b.ID+"/"+itoa(i), leg.Fold, w)
		}
		if last {
			for _, q := range b.Queued {
				prompt(q + "  · queued")
			}
		}
	})
}

// agentLeg is the agent's side (TranscriptRow.tsx · AgentLeg): its face, and
// one bubble with what it ran, folded, and what it said.
func (s *Store) agentLeg(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, key string, fold ChatFold, w float32) {
	if len(fold.Steps) == 0 && fold.Answer == "" {
		return
	}
	unfolded := s.look == LookLog || m.open[key]
	bubbleMax := w - 4 - 30 - 8 - 92
	ui.Row(c).Width(w).Padding(0, 0, 0, 4).Gap(8).AlignItems(ui.Start).Children(func() {
		ui.Box(c).Size(30, 30).Radius(15).Background(k.Paper).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			Avatar(c, FaceOf(a.ID, a.Harness, "idle", a.Orch, "mini"), 22)
		})
		ui.Column(c).MaxWidth(bubbleMax).Padding(10, 13).Gap(14).Background(k.Paper).Border(1, k.Hair2).Radius(4, 16, 16, 16).Children(func() {
			if len(fold.Steps) > 0 {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Row(c).Padding(2, 4).Radius(6).Gap(6).Children(func() {
						arrow := "▸"
						if unfolded {
							arrow = "▾"
						}
						ui.Text(c, arrow+" "+ChatFoldLabel(fold.Thoughts, fold.Tools)).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(k.Muted).NoWrap()
					}).Key("fold-" + key).Label("Steps").OnClick(func() { m.open[key] = !m.open[key] })
					if fold.Answer == "" {
						if now := LatestStepLine(fold.Steps); now != "" {
							ui.Text(c, now).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(k.Muted).Opacity(0.8).SingleLine().MaxWidth(bubbleMax - 140)
						}
					}
				})
				if unfolded {
					s.steps(c, k, fold.Steps, bubbleMax-26)
				}
			}
			if fold.Answer != "" {
				Markdown(c, k, fold.Answer, bubbleMax-26)
			}
			if len(fold.After) > 0 {
				ui.Text(c, "▸ "+ChatFoldLabel(countKind(fold.After, "thought"), countKind(fold.After, "tool"))).Font(Mono).FontSize(11).LetterSpacing(0.22).TextColor(k.Muted)
			}
		})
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
				ui.Text(c, st.Text).Font(Serif).FontSize(12.5).Italic().TextColor(k.Muted).Wrap().Width(w)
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
	ui.Row(c).Absolute().Left(0).Top(y).Size(w, 31.5).Padding(0, 12).Gap(8).AlignItems(ui.Center).Background(k.Card).Children(func() {
		ui.Box(c).Size(8, 8).Radius(4).Background(dot).Opacity(0.55)
		ui.Text(c, text).Font(Sans).FontSize(12.5).TextColor(k.Ink).NoWrap()
		if tool != "" {
			ui.Text(c, tool).Font(Mono).FontSize(11).TextColor(k.Muted).SingleLine().MaxWidth(w * 0.5)
		}
		if phase == "waiting" {
			ui.Box(c).Height(20).Padding(0, 8).Radius(5).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "OPEN TERMINAL").Font(Mono).FontSize(8.5).LetterSpacing(0.68).TextColor(k.Ink)
			}).Key("chat-terminal").Label("Open terminal").OnClick(func() { s.look = LookLive })
		}
	})
}

var _ = time.Second
