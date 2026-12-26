package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// OPENING A CONVERSATION. One answer carries the rail, the newest page and the newest turn; the
// follower starts as soon as it is shown, and does not wait for a page read after it. One opened
// before is on the screen at once and asked for again with its tag: when nothing changed, nothing
// is sent. An opening that takes long says so, with a way to ask again.

// chatSlowAfter is when an opening is said to take long. At p90 it is 88 KB, 5 s on the slowest line
// seen (650 ms, 22 KB/s), and a cold sealed line takes a second or two before it. Past this it is
// the line that is slow or gone; the ask itself goes on, since a large answer may still be coming.
const chatSlowAfter = 10 * time.Second

// heldTag is the tag of the opening held, while the whole of its newest page still is: a reader who
// went far back let go of turns that nothing would bring again.
func (m *chatModel) heldTag() string {
	if !m.loaded || m.unopened || len(m.index) == 0 {
		return ""
	}
	for _, r := range m.index[max(0, len(m.index)-traceWindow):] {
		if m.loadedAt(r.Ordinal) == nil {
			return ""
		}
	}
	return m.tag
}

// readChat opens a conversation and follows it.
func (s *Store) readChat(ctx context.Context, m *chatModel, tag string) {
	src, id := s.src, m.id
	open, err := openChatStream(ctx, src, id, tag)
	switch {
	case ctx.Err() != nil:
		return
	case err != nil:
		s.chatLoadError(ctx, m, err)
	case open.unchanged:
		s.update(func() {
			if ctx.Err() == nil {
				m.asked = time.Time{}
			}
		})
	case open.Window != nil:
		s.readChatWindow(ctx, m, open)
	default:
		go s.readChatWindow(ctx, m, open)
	}
	src.FollowTail(ctx, id, true, func(raw json.RawMessage) {
		var t streamTail
		if json.Unmarshal(raw, &t) != nil {
			return
		}
		s.update(func() {
			if ctx.Err() == nil {
				s.takeLive(ctx, m, t)
			}
		})
	})
}

// askChatAgain gives up the opening on its way, and asks anew.
func (s *Store) askChatAgain(m *chatModel) {
	if s.chat != m {
		return
	}
	m.cancel()
	ctx, cancel := context.WithCancel(s.ctx)
	m.reopen(cancel)
	s.wakeAfter(chatSlowAfter)
	go s.readChat(ctx, m, m.heldTag())
}

// Retry a legacy opening if combining responses failed (for example, a
// host's transport rejected an unusually large bundled reply).
func openChatStream(ctx context.Context, src source.Transcripts, id, tag string) (streamOpen, error) {
	if opening, ok := src.(source.TranscriptOpening); ok {
		answer, err := opening.StreamOpenWithWindow(ctx, id, tag)
		open := streamOpen{tag: answer.Tag, unchanged: answer.Unchanged}
		if err == nil && !answer.Unchanged {
			err = json.Unmarshal(answer.Body, &open)
		}
		if err == nil || ctx.Err() != nil {
			return open, err
		}
	}
	var open streamOpen
	raw, err := src.StreamOpen(ctx, id)
	if err == nil {
		err = json.Unmarshal(raw, &open)
	}
	return open, err
}

// readChatWindow shows an opening: with its page, or, from an older machine that sends only the
// rail and the newest turn, those at once and then the page around them.
func (s *Store) readChatWindow(ctx context.Context, m *chatModel, open streamOpen) {
	if open.Window != nil {
		s.applyChatWindow(ctx, m, open, *open.Window, false)
		return
	}
	hasTail := open.Tail != nil && open.Tail.Block != nil
	if hasTail {
		s.update(func() {
			if ctx.Err() == nil {
				m.shedSeed()
				m.takeOpen(open)
				m.takeOpenTail(open.Tail)
			}
		})
	}
	cur := source.Cursor{Limit: traceWindow, Light: true}
	if n := len(open.Index); n > 0 {
		// The newest window is the one containing the newest row (stream-pager.ts · tail).
		cur.After, _ = anchorFor(sortIndex(open.Index), open.Index[n-1].Identity, traceWindow)
	}
	raw, err := s.src.StreamBlocks(ctx, m.id, cur)
	var page blockPage
	if err == nil {
		err = json.Unmarshal(raw, &page)
	}
	if err != nil {
		s.chatLoadError(ctx, m, err)
		return
	}
	s.applyChatWindow(ctx, m, open, page, hasTail)
}

func (s *Store) applyChatWindow(ctx context.Context, m *chatModel, open streamOpen, page blockPage, opened bool) {
	s.update(func() {
		if ctx.Err() != nil {
			return
		}
		m.shedSeed()
		if !opened {
			m.takeOpen(open)
		}
		m.takePage(page)
		m.loaded = true
		m.takeOpenTail(open.Tail)
		m.asked, m.unopened, m.err = time.Time{}, false, ""
		m.tag = open.tag
		if m.live != "" {
			s.catchUp(ctx, m) // turns the follower told while the page was on its way
		}
	})
}

func (s *Store) chatLoadError(ctx context.Context, m *chatModel, err error) {
	s.update(func() {
		if ctx.Err() != nil {
			return
		}
		m.asked, m.unopened, m.tag = time.Time{}, true, ""
		if !m.loaded {
			m.shedSeed()
			m.loaded = true
			if len(m.blocks) == 0 {
				m.err = err.Error()
			}
		}
	})
}

// slow is whether the opening on its way takes long.
func (m *chatModel) slow() bool { return !m.asked.IsZero() && time.Since(m.asked) >= chatSlowAfter }

// chatAskAgain is the press that asks for the conversation anew.
func (s *Store) chatAskAgain(c *ui.Context, k Ink, m *chatModel) {
	h := float32(28)
	if s.geo().phone {
		h = 40 // a finger's
	}
	tapFeel(ui.Box(c).Height(h).Shrink(0).Padding(0, 12).Radius(k.R(8)).Background(k.Card).Border(1, k.Rule).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, "Ask again").Font(Mono).FontSize(12).TextColor(k.Ink).NoWrap()
	}).Key("chat-ask-again").OnClick(func() { s.askChatAgain(m) }), k.Ink, k.R(8))
}

// chatWaiting is the page of a conversation with nothing to show yet: on its way, late, or not read.
func (s *Store) chatWaiting(c *ui.Context, k Ink, m *chatModel, w, h float32) {
	words := "Reading the conversation…"
	switch {
	case m.err != "":
		words = "The conversation cannot be read: " + m.err
	case m.slow():
		words = "Reading the conversation takes long. The line to the machine may be slow, or gone."
	}
	ui.Column(c).Absolute().Left(0).Top(0).Size(w, h).Gap(12).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Text(c, words).Font(Mono).FontSize(12).Italic().TextColor(k.Muted).Wrap().TextAlign(ui.Center).MaxWidth(w - 80)
		if m.err != "" || m.slow() {
			s.chatAskAgain(c, k, m)
		}
	})
}

// chatLate is the line under turns that are shown while the opening that would confirm them takes
// long, or failed.
func (s *Store) chatLate(c *ui.Context, k Ink, m *chatModel, w float32) {
	words := "Reading what is newer takes long."
	switch {
	case m.unopened:
		words = "What is newer could not be read."
	case !m.slow():
		return
	}
	pad := s.geo().chatPad
	ui.Row(c.Key("chat-late")).Width(w).Padding(10, pad).Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Text(c, words).Font(Mono).FontSize(11).Italic().TextColor(k.Muted).Wrap().Shrink(1)
		s.chatAskAgain(c, k, m)
	})
}
