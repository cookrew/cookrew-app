package app

import (
	"sync"

	"github.com/egoist/mygo/ui"
)

// WHAT A BUILD OF A CONVERSATION COSTS. Every frame of the follower, every activity and every step
// of a finger's pan builds the page again, and it built each turn held: under a millisecond for a
// short conversation, 6 to 10 ms for 60 turns on a desk's processor (2026-12-27), a phone's several
// times that. Two things are not done again:
//
//   - what a reply parses to, and how a turn is cut into its legs: the same for the same words;
//   - on a phone, a turn out of sight: a space of its measured height stands for it, as in the feed
//     (agents_chat.go). A desk builds every turn it holds: Select All takes what is built.

// rowsAhead is how far out of sight a turn is built before it comes in (the feed's).
const rowsAhead = 200

// rowsDense builds every turn held on a phone too (a test's comparison).
var rowsDense bool

// rowsLook is what a turn's height hangs on beside its own words.
type rowsLook struct {
	w          float32
	look, skin string
	translated int // the turn shown in another language, by ordinal + 1
}

// rowsFor lets go of the heights when what they hang on changed.
func (m *chatModel) rowsFor(l rowsLook) {
	if m.rowsLook != l {
		m.rowsLook, m.heights = l, nil
	}
}

// rowAs is what a row was built from. A row's measure is the last frame's, so it is this turn's
// height only when that frame built the same.
type rowAs struct {
	id       string
	shape    turnShape
	light    bool
	open     uint64 // its folds, a bit each
	last     bool
	ended    bool
	dayAbove bool
	room     int
}

func (m *chatModel) rowOf(b *TraceBlock, last, ended, dayAbove bool, room int) rowAs {
	r := rowAs{id: b.ID, shape: b.shape(), light: b.Light, last: last, ended: ended, dayAbove: dayAbove, room: room}
	for i := 0; i <= len(b.Added) && i < 64; i++ {
		if m.open[b.ID+"/"+itoa(i)] {
			r.open |= 1 << i
		}
	}
	return r
}

// built notes what a turn's row is built from now, and drops the height of another.
func (m *chatModel) built(ordinal int, as rowAs) {
	if m.rows[ordinal] == as {
		return
	}
	if m.rows == nil {
		m.rows = map[int]rowAs{}
	}
	m.rows[ordinal] = as
	delete(m.heights, ordinal)
}

// inSight is whether a turn from y down, h tall, is in the view or close to it.
func (m *chatModel) inSight(y, h float32) bool {
	at := min(m.scroll.Y, max(0, m.scroll.MaxY)) // at the foot it is MaxFloat32 until it is laid out
	return y+h >= at-rowsAhead && y <= at+m.viewH+rowsAhead
}

// legMemo is a turn's legs and the turn they were cut from.
type legMemo struct {
	of   TraceBlock
	legs []ChatLeg
}

func sameSlice[T any](a, b []T) bool {
	return len(a) == len(b) && (len(a) == 0 || &a[0] == &b[0])
}

// legsOf is ChatLegsOf, cut once for a turn as it is. A turn's steps are replaced, never written in
// place (chat_steps.go · withSteps), so the same slice is the same steps.
func (m *chatModel) legsOf(b TraceBlock) []ChatLeg {
	ended := func(b TraceBlock) bool { return b.Final != nil && *b.Final }
	if held, ok := m.legs[b.ID]; ok && held.of.Reply == b.Reply && ended(held.of) == ended(b) &&
		sameSlice(held.of.Activity, b.Activity) && sameSlice(held.of.Thoughts, b.Thoughts) && sameSlice(held.of.Added, b.Added) {
		return held.legs
	}
	if m.legs == nil || len(m.legs) > 2*traceMax {
		m.legs = map[string]legMemo{}
	}
	legs := ChatLegsOf(b)
	m.legs[b.ID] = legMemo{b, legs}
	return legs
}

// parsedMost is how much text the parsed replies kept were made from, before they are let go.
const parsedMost = 2 << 20

var parsedMd struct {
	mu     sync.Mutex
	blocks map[string][]MdBlock
	held   int
}

// parsedMarkdown is ParseMarkdown, once for the same words. Nobody writes what it answers.
func parsedMarkdown(src string) []MdBlock {
	parsedMd.mu.Lock()
	defer parsedMd.mu.Unlock()
	if blocks, ok := parsedMd.blocks[src]; ok {
		return blocks
	}
	blocks := ParseMarkdown(src)
	if parsedMd.blocks == nil || parsedMd.held+len(src) > parsedMost {
		parsedMd.blocks, parsedMd.held = map[string][]MdBlock{}, 0
	}
	parsedMd.blocks[src] = blocks
	parsedMd.held += len(src)
	return blocks
}

// chatRecord is the scroll's column: the room's words before the conversation, then its turns.
func (s *Store) chatRecord(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, w float32, before func() ui.Element, rooms map[int]p7RowRoom) {
	pad := s.geo().chatPad
	// The record's words select and copy as the page's do (one selection over every
	// turn: a drag, a double or triple click, Cmd+C, the context menu's Copy); the
	// folds and buttons in it keep their clicks.
	col := ui.Column(c).Width(w).Padding(6, 0, 40, 0).Selectable()
	// Words held selected stay on the page wherever the view goes.
	m.sparse = s.geo().phone && !rowsDense && len(col.SelectedTexts()) == 0
	col.Children(func() {
		top := float32(6)
		if before != nil {
			top += before().Bounds().H
		}
		s.chatRows(c, k, a, m, w-2*pad, top, rooms)
		s.chatLate(c, k, m, w)
	})
}
