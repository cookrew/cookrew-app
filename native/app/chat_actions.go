package app

import (
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

// A FEED BLOCK'S ACTIONS (owner 12-18, L271: More / Mark read / Reply 不直白). The three were one
// grey pill each, though More opens one bubble and the other two act on the agent's whole turn,
// and "Mark read" took the block away without saying so. Now:
//   - a long bubble folds with "Show all · +N lines" inside it (chat_bubbles.go), not a pill;
//   - ↩ Reply is the block's main act, in the accent: the box takes the agent, and the words
//     sent to it read its reply (markSent → chatReadOnSend);
//   - ✓ Got it clears the block, which folds to one line with Undo for chatUndoFor before the
//     read is sent, so a press in error costs nothing on the Mac;
//   - on a finger, a swipe right is Got it and a swipe left is Reply, as Mail's rows.

// chatUndoFor is how long a cleared block waits with its Undo before the read is sent.
var chatUndoFor = 4 * time.Second

const (
	chatSwipeReveal  = 96 // px a block moves at most under a finger
	chatSwipeTrigger = 64 // px past which a let-go swipe acts
)

// chatCleared is a Got it waiting out its Undo: the turn it cleared, so a newer reply that lands
// meanwhile is not read with it.
type chatCleared struct {
	until       time.Time
	since, turn float64
}

// chatBlockStatus is the state a feed block shows: offline with an unread reply reads as done,
// and an agent watching a monitor or its subagents is still working.
func (s *Store) chatBlockStatus(a FleetAgent) (status string, watching bool) {
	status = s.statusOf(a)
	if status != "failed" && s.slipUnreadOffline(a) {
		status = "done"
	}
	watching = s.chatWatching(a)
	if watching {
		status = "working" // still on the job, waiting on another task or another person
	}
	return status, watching
}

// chatCanClear reports whether the block of a offers Got it now.
func (s *Store) chatCanClear(a FleetAgent) bool {
	status, _ := s.chatBlockStatus(a)
	read, _ := chatActions(status, s.chatUnread(a))
	return read
}

// chatGotIt is ✓ Got it (or a swipe right): the block folds to its Undo line now, and the
// read goes when the Undo has stood its time untouched.
func (s *Store) chatGotIt(a FleetAgent) {
	if !s.chatCanClear(a) {
		return
	}
	if s.chatClearing == nil {
		s.chatClearing = map[string]chatCleared{}
	}
	mark := chatCleared{time.Now().Add(chatUndoFor), s.slipSince(a), chatPhaseSince(a)}
	s.chatClearing[a.ID] = mark
	if chatUndoFor <= 0 || s.update == nil || s.ctx == nil {
		s.chatClearDue(a.ID, mark)
		return
	}
	id, up, ctx := a.ID, s.update, s.ctx
	time.AfterFunc(chatUndoFor, func() {
		if ctx.Err() == nil {
			up(func() { s.chatClearDue(id, mark) })
		}
	})
}

// chatClearDue sends the read a Got it owes, unless it was undone, pressed again since, or the
// agent wrote anew meanwhile (the new reply stays, unread).
func (s *Store) chatClearDue(id string, mark chatCleared) {
	if got, ok := s.chatClearing[id]; !ok || got != mark {
		return
	}
	delete(s.chatClearing, id)
	a := s.slipAgent(id)
	if a == nil || s.slipSince(*a) != mark.since || chatPhaseSince(*a) != mark.turn {
		return
	}
	s.chatMarkRead(*a)
}

// chatUndoClear is Undo: the block comes back as it was, nothing sent.
func (s *Store) chatUndoClear(id string) {
	delete(s.chatClearing, id)
}

// chatClearPending reports whether a's block is folded to its Undo line.
func (s *Store) chatClearPending(id string) bool {
	_, ok := s.chatClearing[id]
	return ok
}

// chatReadOnSend is a reply that reads what it answers (owner 12-18 D2: 回复即已读): words sent
// to an agent whose block offers Got it clear that block at once, with no Undo to wait out.
func (s *Store) chatReadOnSend(id, text string) {
	if jsTrim(text) == "" {
		return
	}
	a := s.slipAgent(id)
	if a == nil || !s.chatCanClear(*a) {
		return
	}
	delete(s.chatClearing, id)
	s.chatMarkRead(*a)
}

// chatActionRow is a block's ↩ Reply and ✓ Got it, Reply first. A running agent offers Reply
// alone, outlined: its turn is not over, so a word to it is a nudge, not the next thing to do.
func (s *Store) chatActionRow(c *ui.Context, k Ink, a FleetAgent, read, reply bool) {
	again := s.chatCanTryAgain(a)
	if !read && !reply && !again {
		return
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		if again {
			chatActionButton(c, k, "chat-again-"+a.ID, "again", "Try again", true, func() { s.chatTryAgain(a) }).Label("Try again: " + a.Name)
		}
		if read || reply {
			chatActionButton(c, k, "chat-reply-"+a.ID, "reply", "Reply", read && !again, func() { s.chatPick(a, true) })
		}
		if read {
			chatActionButton(c, k, "chat-got-it-"+a.ID, "check", "Got it", false, func() { s.chatGotIt(a) })
		}
		s.memberStopButton(c, k, a) // a room member stops a running turn here (room_turn_acts.go)
	})
}

// chatActionButton is one of a block's acts: its glyph and word, filled in the accent when it is
// the block's main act, else outlined on the paper.
func chatActionButton(c *ui.Context, k Ink, key, glyph, word string, main bool, press func()) ui.Element {
	fg, bg, edge := k.Ink, ui.Color{}, k.Hair2
	if main {
		fg, bg, edge = k.OnGold, k.Gold, k.Gold
	}
	b := ui.Row(c.Key(key)).AlignSelf(ui.Start).AlignItems(ui.Center).Gap(5).Padding(5, 11).
		Radius(k.R(8)).Border(1, edge).Label(word).Children(func() {
		chatGlyph(c, glyph, fg, 13)
		t := ui.Text(c, word).Font(k.face()).FontSize(12.5).TextColor(fg).SingleLine()
		if k.sorbet != nil {
			t.FontSize(14).FontWeight(700)
		} else if main {
			t.FontWeight(600)
		}
	})
	if k.sorbet != nil {
		b.Height(sorbetActionH).Padding(0, 14).Radius(k.R(sorbetActionR)).Background(k.Paper2)
	}
	if main {
		b.Background(bg)
	}
	return tapButton(b, k.Ink, k.R(8), false, press)
}

// chatClearedLine is a block folded by Got it: who was cleared, and Undo, for chatUndoFor.
func (s *Store) chatClearedLine(c *ui.Context, k Ink, a FleetAgent, width float32) ui.Element {
	return ui.Row(c.Key("chat-agent-"+a.ID)).Width(width).AlignItems(ui.Center).Gap(8).Padding(6, 10).
		Radius(k.R(10)).Background(k.Paper2).Transition(slipIn).Children(func() {
		chatGlyph(c, "check", k.Moss, 13)
		ui.Text(c, "Cleared "+a.Name).Font(k.face()).FontSize(12.5).TextColor(k.Muted).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		undo := ui.Box(c.Key("chat-undo-"+a.ID)).Padding(3, 8).Radius(k.R(6)).Label("Undo").Children(func() {
			ui.Text(c, "Undo").Font(k.face()).FontSize(12.5).FontWeight(600).TextColor(k.SealText).SingleLine()
		})
		tapButton(undo, k.Ink, k.R(6), false, func() { s.chatUndoClear(a.ID) })
	})
}

// chatSwipeOffset is where block id rests under a finger.
func (s *Store) chatSwipeOffset(id string) *ui.Point {
	if s.chatSwipe == nil {
		s.chatSwipe = map[string]*ui.Point{}
	}
	off := s.chatSwipe[id]
	if off == nil {
		off = &ui.Point{}
		s.chatSwipe[id] = off
	}
	return off
}

// chatSwipeBlock lays a block under a finger: swiped right past chatSwipeTrigger it is Got it,
// swiped left it is Reply, and either way it springs back. What a swipe will do shows under the
// block as it moves: ✓ Got it on the left, ↩ Reply on the right.
func (s *Store) chatSwipeBlock(c *ui.Context, k Ink, a FleetAgent, read, reply bool, width float32, block func() ui.Element) ui.Element {
	off := s.chatSwipeOffset(a.ID)
	left, right := float32(0), float32(0)
	if read {
		right = chatSwipeReveal
	}
	if reply {
		left = chatSwipeReveal
	}
	return ui.Box(c.Key("chat-swipe-" + a.ID)).Width(width).Clip().Radius(k.R(10)).Children(func() {
		row := block().Background(k.Paper).Draggable(off, ui.DraggableOptions{
			Axis:   ui.Horizontal,
			Bounds: &ui.Rect{X: -left, W: left + right},
			Snap: func(p ui.Point) ui.Point {
				switch {
				case read && p.X >= chatSwipeTrigger:
					s.chatGotIt(a)
				case reply && p.X <= -chatSwipeTrigger:
					s.chatPick(a, true)
				}
				return ui.Point{}
			},
		})
		// Only a block on the move has anything under it: at rest no hidden words stand there
		// for a screen reader, and the frames it moves in are built (DragOffset).
		switch moved := row.DragOffset(); {
		case moved.X > 0:
			chatSwipeUnder(c, k, a.ID, "check", "Got it", k.Moss, k.OnSeal, true)
		case moved.X < 0:
			chatSwipeUnder(c, k, a.ID, "reply", "Reply", k.Gold, k.OnGold, false)
		}
	})
}

// chatSwipeUnder is what lies under a swiped block at one end: its glyph and word on its colour.
func chatSwipeUnder(c *ui.Context, k Ink, id, glyph, word string, bg, fg ui.Color, atLeft bool) {
	// It fills the whole block from behind, its word at its own end: a block pulled past the
	// reveal shows no paper between the colour and itself.
	under := ui.Row(c.Key("chat-swipe-"+glyph+"-"+id)).Absolute().Top(0).Bottom(0).Left(0).Right(0).ZIndex(-1).
		Background(bg).AlignItems(ui.Center).Gap(5).Padding(0, 22).PassThrough()
	if atLeft {
		under.Justify(ui.Start)
	} else {
		under.Justify(ui.End)
	}
	under.Children(func() {
		chatGlyph(c, glyph, fg, 14)
		ui.Text(c, word).Font(k.face()).FontSize(12).FontWeight(600).TextColor(fg).SingleLine()
	})
}

// The few strokes a block's acts are drawn with, 16 units square, in the icon set's own line.
var chatGlyphPaths = map[string]string{
	"reply":   `<path d="M6.2 3.6 L2.6 7.2 L6.2 10.8"/><path d="M2.9 7.2 H9.2 Q13.4 7.2 13.4 11.4 V12.6"/>`,
	"check":   `<path d="M3 8.6 L6.4 12 L13 4.6"/>`,
	"fold":    `<path d="M4 6 L8 10 L12 6"/>`,
	"unfold":  `<path d="M4 10 L8 6 L12 10"/>`,
	"copy":    `<rect x="5.6" y="5.6" width="8" height="8" rx="1.8"/><path d="M10.4 3.2 V3 Q10.4 2.4 9.6 2.4 H4 Q2.4 2.4 2.4 4 V9.6 Q2.4 10.4 3.2 10.4"/>`,
	"copyall": `<path d="M2.6 4 H13.4 M2.6 8 H13.4 M2.6 12 H9"/>`,
	"forward": `<path d="M9.8 3.6 L13.4 7.2 L9.8 10.8"/><path d="M13.1 7.2 H6.8 Q2.6 7.2 2.6 11.4 V12.6"/>`,
	"again":   `<path d="M12.6 8a4.6 4.6 0 1 1-1.4-3.3"/><path d="M12.8 2.6v2.6h-2.6"/>`,
	"stop":    `<rect x="4" y="4" width="8" height="8" rx="1.5"/>`,
}

var (
	chatGlyphMu    sync.Mutex
	chatGlyphCache = map[string]*ui.SVG{}
)

// chatGlyph draws one of chatGlyphPaths in col at size.
func chatGlyph(c *ui.Context, name string, col ui.Color, size float32) ui.Element {
	return ui.Image(c, chatGlyphSVG(name, col)).Size(size, size).Shrink(0)
}

func chatGlyphSVG(name string, col ui.Color) *ui.SVG {
	key := fmt.Sprintf("%s/%02x%02x%02x%02x", name, col.R, col.G, col.B, col.A)
	chatGlyphMu.Lock()
	defer chatGlyphMu.Unlock()
	if g, ok := chatGlyphCache[key]; ok {
		return g
	}
	hex := fmt.Sprintf("#%02x%02x%02x", col.R, col.G, col.B)
	opacity := ""
	if col.A < 255 {
		opacity = fmt.Sprintf(` opacity="%.3f"`, float32(col.A)/255)
	}
	src := `<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"` + opacity + `><g fill="none" stroke="` + hex +
		`" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` + chatGlyphPaths[name] + `</g></svg>`
	g := ui.MustParseSVG([]byte(strings.TrimSpace(src)))
	chatGlyphCache[key] = g
	return g
}
