package app

import (
	"context"
	"encoding/json"
	"math"
	"slices"
	"sort"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The transcript, paged (TranscriptView.tsx): the scroll spans every turn the
// stream's index names, a loaded turn at its own height and every other one
// an estimated placeholder, so scrolling into history walks placeholders
// instead of hitting the top. The turn at the top of the view is filled with
// the window around it; full turns are kept to 60 around it; the index pages
// backwards as the reader nears its oldest row. At the foot it follows the
// live turn; read away from the foot, a fill never moves what is being read.

type chatModel struct {
	id     string
	blocks []TraceBlock // the full turns held, by ordinal
	final  bool         // the newest turn has ended
	loaded bool
	err    string
	cancel context.CancelFunc
	scroll ui.ScrollState
	stuck  bool            // at the foot: new turns keep it there
	open   map[string]bool // folds opened by a press, by block id and leg

	index    []StreamCheckpoint // the rail's rows, ascending
	back     string             // the index's backwards cursor
	atOldest bool
	total    int
	est      float64 // a placeholder's height

	// What the last frame painted: each row's box and the view's, by ordinal.
	mu    sync.Mutex
	seen  map[int]ui.Rect
	viewR ui.Rect

	active    int // the ordinal at the top of the view; hasActive false at the foot
	hasActive bool
	frac      float64 // active's place in the identity space (1 = live)
	seek      *chatSeek

	lastY    float32 // where the scroll was left: a different Y is the reader's move
	anchorH  float32 // the view's height as the foot's anchor last saw it (settleChat)
	filling  bool
	fillNext int
	paging   bool

	// Each held turn's height as the last frame laid it out, in view or not: the
	// placeholders' height is guessed from all of them (TranscriptView.tsx · refine).
	heights map[int]float32

	// ahead: the blocks are the feed's own turns, shown until the record answers (chat_seed.go).
	ahead bool

	// The steps' words, read when they are shown (chat_steps.go): one read at a time, and the
	// turns, by identity, whose read failed.
	stepsAsking bool
	stepsFailed map[string]bool

	// What the follower told, against which its next frame is held (chat_gap.go).
	live     string // the newest turn it told since the transcript was opened, by identity
	told     int    // how many turns the record had
	unsure   int    // a turn it followed until another came, never told to have ended
	gaveUp   int    // a hole the machine did not fill
	catching bool
}

// chatSeek holds a turn at a place in the view while the rows around it settle.
type chatSeek struct {
	id    int
	top   float32
	tries int
}

type streamTail struct {
	Block *TraceBlock `json:"block"`
	Final bool        `json:"final"`
	Total int         `json:"total"`
	Held  string      `json:"held"` // the newest turn is the opening window's last, not sent again
}

type streamOpen struct {
	Index           []StreamCheckpoint `json:"index"`
	Tail            *streamTail        `json:"tail"`
	Window          *blockPage         `json:"window"`
	BackwardsCursor *string            `json:"backwardsCursor"`
	RolledBack      []RollbackNote     `json:"rolledBack"`
}

type blockPage struct {
	Blocks       []TraceBlock `json:"blocks"`
	Total        int          `json:"total"`
	UnknownAfter bool         `json:"unknownAfter"` // the turn it was to follow is not in the record
}

// chatKeepMax is how many transcripts stay held after their full view lets go
// (owner 12-18: opening an agent again must not read its whole record again).
const chatKeepMax = 8

// chatOf is the full view's transcript, opened on first sight: the index and
// the open turn, then the newest window, then the live tail. One seen before
// comes back from the keep at once, as it was left, and reads again behind it.
func (s *Store) chatOf(id string) *chatModel {
	if s.chat != nil && s.chat.id == id {
		return s.chat
	}
	s.letGoChat()
	ctx, cancel := context.WithCancel(s.ctx)
	m := s.takeKeptChat(id)
	if m == nil {
		m = &chatModel{id: id, open: map[string]bool{}, est: traceEstimate}
		s.chatSeed(m)
	}
	m.reopen(cancel)
	s.chat = m
	go s.readChat(ctx, m)
	return m
}

// letGoChat stops the transcript in view following and keeps what it holds.
func (s *Store) letGoChat() {
	m := s.chat
	if m == nil {
		return
	}
	m.cancel()
	s.chat = nil
	if m.err != "" || !m.loaded {
		return
	}
	kept := slices.DeleteFunc(slices.Clone(s.chatKept), func(x *chatModel) bool { return x.id == m.id })
	kept = append(kept, m)
	if over := len(kept) - chatKeepMax; over > 0 {
		kept = kept[over:]
	}
	s.chatKept = kept
}

// takeKeptChat is the transcript of id the keep holds, out of the keep; nil when it holds none.
func (s *Store) takeKeptChat(id string) *chatModel {
	i := slices.IndexFunc(s.chatKept, func(x *chatModel) bool { return x.id == id })
	if i < 0 {
		return nil
	}
	m := s.chatKept[i]
	s.chatKept = slices.Delete(slices.Clone(s.chatKept), i, i+1)
	return m
}

// reopen sets a transcript up to be read (again): at the foot, following, nothing in flight.
func (m *chatModel) reopen(cancel context.CancelFunc) {
	m.cancel = cancel
	m.err = ""
	m.stuck, m.hasActive, m.active, m.frac, m.seek = true, false, 0, 1, nil
	m.live, m.gaveUp, m.catching = "", 0, false
	if n := len(m.blocks); n > 0 && !m.final && !m.ahead {
		m.unsure = m.blocks[n-1].Ordinal // left while it was at work: its end is not here
	}
	m.scroll.Y = math.MaxFloat32
}

// readChat shows the opening answer as soon as it has a turn to display. The
// history window fills in above it while the current turn is already readable.
func (s *Store) readChat(ctx context.Context, m *chatModel) {
	src, id := s.src, m.id
	open, err := openChatStream(ctx, src, id)
	if err == nil && ctx.Err() == nil {
		s.readChatWindow(ctx, m, open)
	} else if err != nil {
		s.chatLoadError(ctx, m, err)
	}
	if ctx.Err() != nil {
		return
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

// Retry a legacy opening if combining responses failed (for example, a
// host's transport rejected an unusually large bundled reply).
func openChatStream(ctx context.Context, src source.Transcripts, id string) (streamOpen, error) {
	decode := func(raw json.RawMessage, err error) (open streamOpen, _ error) {
		if err != nil {
			return open, err
		}
		err = json.Unmarshal(raw, &open)
		return open, err
	}
	if opening, ok := src.(source.TranscriptOpening); ok {
		open, err := decode(opening.StreamOpenWithWindow(ctx, id))
		if err == nil || ctx.Err() != nil {
			return open, err
		}
	}
	return decode(src.StreamOpen(ctx, id))
}

func (s *Store) readChatWindow(ctx context.Context, m *chatModel, open streamOpen) {
	if open.Window != nil {
		s.applyChatWindow(ctx, m, open, *open.Window, false)
		return
	}
	// Older hosts send only the rail and the tail in their opening answer.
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
	})
}

func (s *Store) chatLoadError(ctx context.Context, m *chatModel, err error) {
	s.update(func() {
		if ctx.Err() == nil && !m.loaded {
			m.shedSeed()
			m.loaded = true
			if len(m.blocks) == 0 {
				m.err = err.Error()
			}
		}
	})
}

// takeOpen is the stream's opening answer: its index, and where the index pages back from. A
// transcript read before keeps the older rows it paged in.
func (m *chatModel) takeOpen(open streamOpen) {
	fresh := sortIndex(open.Index)
	held := m.rowsBefore(fresh)
	deeper := m.loaded && len(held) > 0 && (len(fresh) == 0 || held[0].Ordinal < fresh[0].Ordinal)
	if m.loaded {
		fresh = mergeIndex(held, fresh)
	}
	m.index = fresh
	m.dropUnnamed()
	for _, n := range open.RolledBack {
		for i := range m.index {
			if m.index[i].Ordinal >= n.FromOrdinal {
				m.index[i].RolledBack = true
			}
		}
	}
	if deeper {
		return // the cursor it paged back with still reaches past what it holds
	}
	m.atOldest = open.BackwardsCursor == nil
	if open.BackwardsCursor != nil {
		m.back = *open.BackwardsCursor
	}
}

func sortIndex(index []StreamCheckpoint) []StreamCheckpoint {
	out := append([]StreamCheckpoint(nil), index...)
	sort.SliceStable(out, func(i, j int) bool { return out[i].Ordinal < out[j].Ordinal })
	return out
}

// mergeIndex adds rows by identity, a row's marks kept when a newer copy has none (stream-reducer.ts).
func mergeIndex(cur, in []StreamCheckpoint) []StreamCheckpoint {
	at := map[string]int{}
	out := append([]StreamCheckpoint(nil), cur...)
	for i, r := range out {
		at[r.Identity] = i
	}
	for _, r := range in {
		if i, ok := at[r.Identity]; ok {
			if r.Marks == nil {
				r.Marks = out[i].Marks
			}
			out[i] = r
			continue
		}
		at[r.Identity] = len(out)
		out = append(out, r)
	}
	return sortIndex(out)
}

// takeOpenTail is the opening's newest turn, unless the follower has told one since.
func (m *chatModel) takeOpenTail(t *streamTail) {
	if t == nil || m.live != "" {
		return
	}
	m.takeTail(*t)
	m.told = max(m.told, t.Total)
}

// takeTail is the open turn as the stream pushed it: its row on the rail, its block in place.
func (m *chatModel) takeTail(t streamTail) {
	if t.Total > 0 {
		m.total = t.Total
	}
	if t.Block == nil {
		if n := len(m.blocks); n > 0 && t.Held != "" && m.blocks[n-1].ID == t.Held {
			m.final = t.Final
		}
		return
	}
	b := *t.Block
	m.index = mergeIndex(m.index, []StreamCheckpoint{railRow(b)})
	m.blocks = mergeTrace(m.blocks, []TraceBlock{b})
	m.final = t.Final
	if m.stuck {
		m.scroll.Y = math.MaxFloat32
	}
}

func headOf(prompt string) string {
	for i, r := range prompt {
		if r == '\n' {
			return prompt[:i]
		}
	}
	return prompt
}

// ingest merges a window in and keeps 60 full turns around the one in view;
// read away from the foot, the turn at the top is held where it is.
func (m *chatModel) ingest(p blockPage) {
	if p.Total > 0 {
		m.total = p.Total
		m.blocks = pruneToTotal(m.blocks, p.Total)
	}
	anchor := math.MaxInt
	if !m.stuck && m.hasActive {
		anchor = m.active
		if m.seek == nil {
			m.mu.Lock()
			if r, ok := m.seen[m.active]; ok {
				m.seek = &chatSeek{id: m.active, top: r.Y - m.viewR.Y}
			}
			m.mu.Unlock()
		}
	}
	m.blocks = evictTrace(mergeTrace(m.blocks, p.Blocks), anchor, traceMax)
	if m.stuck {
		m.scroll.Y = math.MaxFloat32
	}
}

func (m *chatModel) loadedAt(ordinal int) *TraceBlock {
	i := sort.Search(len(m.blocks), func(i int) bool { return m.blocks[i].Ordinal >= ordinal })
	if i < len(m.blocks) && m.blocks[i].Ordinal == ordinal {
		return &m.blocks[i]
	}
	return nil
}

// turnTimes is when a turn began and ended, held or only named by the index; 0 for not known.
func (m *chatModel) turnTimes(ordinal int) (from, to float64) {
	if b := m.loadedAt(ordinal); b != nil {
		return b.StartedAt, b.EndedAt
	}
	i := sort.Search(len(m.index), func(i int) bool { return m.index[i].Ordinal >= ordinal })
	if i < len(m.index) && m.index[i].Ordinal == ordinal {
		return m.index[i].StartedAt, m.index[i].EndedAt
	}
	return 0, 0
}

func (m *chatModel) identityOf(ordinal int) string {
	for _, r := range m.index {
		if r.Ordinal == ordinal {
			return r.Identity
		}
	}
	return ""
}

func (m *chatModel) space() []int {
	ids := make([]int, len(m.index))
	for i, r := range m.index {
		ids[i] = r.Ordinal
	}
	return transcriptIdentitySpace(ids, m.blocks)
}

// fill reads the window around an unloaded turn; one at a time, the latest ask served next.
func (s *Store) fillChat(m *chatModel, ordinal int) {
	if m.loadedAt(ordinal) != nil {
		return
	}
	if m.filling {
		m.fillNext = ordinal
		return
	}
	identity := m.identityOf(ordinal)
	if identity == "" {
		return
	}
	after, _ := anchorFor(m.index, identity, traceWindow)
	m.filling, m.fillNext = true, 0
	src, ctx, id := s.src, s.ctx, m.id
	go func() {
		raw, err := src.StreamBlocks(ctx, id, source.Cursor{After: after, Limit: traceWindow, Light: true})
		var page blockPage
		if err == nil {
			err = json.Unmarshal(raw, &page)
		}
		s.update(func() {
			m.filling = false
			if s.chat != m {
				return
			}
			if err == nil {
				m.takePage(page)
			}
			if next := m.fillNext; next != 0 {
				m.fillNext = 0
				s.fillChat(m, next)
			}
		})
	}()
}

// pageBack reads the index page older than the oldest row held (page-back.ts).
func (s *Store) pageChatBack(m *chatModel) {
	ix, ok := s.src.(source.StreamIndexer)
	if !ok || m.paging || m.atOldest || m.back == "" {
		return
	}
	m.paging = true
	ctx, id, before := s.ctx, m.id, m.back
	go func() {
		raw, err := ix.StreamIndex(ctx, id, source.Cursor{Before: before, Limit: 100})
		var page struct {
			Checkpoints     []StreamCheckpoint `json:"checkpoints"`
			BackwardsCursor *string            `json:"backwardsCursor"`
			Total           int                `json:"total"`
		}
		if err == nil {
			err = json.Unmarshal(raw, &page)
		}
		s.update(func() {
			m.paging = false
			if s.chat != m || err != nil {
				return
			}
			oldest := 0
			if len(m.index) > 0 {
				oldest = m.index[0].Ordinal
			}
			m.index = mergeIndex(m.index, page.Checkpoints)
			if page.BackwardsCursor == nil || (len(m.index) > 0 && m.index[0].Ordinal == oldest) {
				m.atOldest = true
			} else {
				m.back = *page.BackwardsCursor
			}
			if page.Total > 0 {
				m.total = page.Total
			}
		})
	}()
}

// settle reads what the last frame painted: holds a seek, finds the turn at
// the top, fills it, pages the index, and refines the placeholders' height.
func (s *Store) settleChat(c *ui.Context, m *chatModel, viewH float32) {
	// The keyboard, the tray or the box growing change the view's height: a reader off the foot
	// keeps what stood at it there, the turns moving up by what was taken (owner 12-19 L357:
	// 「手机键盘popout需要把对话对应顶起」); the pin keeps a reader at the foot below.
	if was := m.anchorH; was > 0 && was != viewH && !m.stuck && !m.scroll.Scrolling() {
		m.scroll.Y = keepFootY(min(m.scroll.Y, m.scroll.MaxY), float64(was), float64(viewH))
		m.lastY = m.scroll.Y
	}
	m.anchorH = viewH
	m.mu.Lock()
	seen, view := m.seen, m.viewR
	m.seen = map[int]ui.Rect{}
	m.mu.Unlock()
	if len(seen) == 0 {
		return
	}
	if sk := m.seek; sk != nil {
		sk.tries++
		if r, ok := seen[sk.id]; ok {
			off := (r.Y - view.Y) - sk.top
			if math.Abs(float64(off)) > 1 && sk.tries < 8 {
				m.scroll.Y += off
				c.Invalidate()
				return
			}
			m.seek = nil
		} else if sk.tries < 8 {
			m.scroll.Y = m.offsetOf(sk.id, seen) - sk.top
			c.Invalidate()
			return
		} else {
			m.seek = nil
		}
	}
	// The pin is the reader's: only a scroll they made can drop it or take it
	// up again. Growth under a pinned view (a fill, a placeholder's new height)
	// re-sticks the foot (TranscriptView.tsx · the pin, enforced).
	// Any move up leaves the foot, however small: a touchpad and a wheel's glide
	// come a few DIPs a frame, and judged by the 24 of isAtBottom each step was
	// taken back to the foot before the next one came. Only a move down takes
	// the pin up again. Pinned, a Y under where it was left AND under the foot is
	// the reader's; under the foot alone, the record grew beneath a still view.
	y, foot := m.scroll.Y, m.scroll.MaxY
	switch {
	case m.stuck:
		if y < foot-0.5 && y < m.lastY-0.5 {
			m.stuck = false
		}
	case y > m.lastY:
		m.stuck = isAtBottom(float64(y), float64(foot+viewH), float64(viewH))
	}
	defer func() {
		// The foot is written only when the view is off it: any write is the app
		// taking the scroll over (mygo · adoptScroll), which ends a wheel's glide,
		// so writing it every frame held a notch up from ever moving.
		if m.stuck && m.scroll.Y < m.scroll.MaxY-0.5 {
			m.scroll.Y = math.MaxFloat32
		}
		m.lastY = min(m.scroll.Y, m.scroll.MaxY)
	}()
	m.hasActive = false
	if !m.stuck {
		best, top := 0, float32(math.Inf(-1))
		for id, r := range seen {
			rel := r.Y - view.Y
			if rel <= 8 && rel > top {
				best, top = id, rel
			}
		}
		if !math.IsInf(float64(top), -1) {
			m.active, m.hasActive = best, true
		}
	}
	sp := m.space()
	m.frac = fractionOfIdentity(sp, m.active, m.hasActive)
	if m.hasActive {
		if m.loadedAt(m.active) == nil {
			s.fillChat(m, m.active)
		}
		if len(m.index) > 0 && m.active-m.index[0].Ordinal <= 10 {
			s.pageChatBack(m)
		}
	}
	m.refineChat()
}

// refineChat guesses the placeholders' height again, pinned, from every turn held
// as laid out — not the ones painted last frame: those are the view's, and a
// guess that moved with the view resized every placeholder above it, which
// moved the view, which moved the guess, each frame the app drew (12-04: the
// foot and a place a few placeholders up, by turns). A new guess moves all that
// is above the foot, so the foot is written in the same frame, not the next.
func (m *chatModel) refineChat() {
	if !m.stuck {
		return
	}
	var hs []float64
	for _, b := range m.blocks {
		if h, ok := m.heights[b.Ordinal]; ok {
			hs = append(hs, float64(h))
		}
	}
	if next := refineEstimate(m.est, hs); math.Abs(next-m.est) > 8 {
		m.est = next
		m.scroll.Y = math.MaxFloat32
	}
}

// measureChat notes a held turn's height as the last frame laid it out, in view
// or not: a Draw runs only for what is painted.
func (m *chatModel) measureChat(id int, row ui.Element) {
	if r := row.Bounds(); r.H > 0 {
		if m.heights == nil {
			m.heights = map[int]float32{}
		}
		m.heights[id] = r.H
	}
}

// offsetOf is an ordinal's top in the scroll, from what was painted and the placeholders' height.
func (m *chatModel) offsetOf(id int, seen map[int]ui.Rect) float32 {
	y := float32(0)
	for _, o := range m.space() {
		if o >= id {
			return y
		}
		if r, ok := seen[o]; ok {
			y += r.H
		} else {
			y += float32(m.est)
		}
	}
	return y
}

// chatRows draws the identity space: a turn where it is held, a placeholder where it is not.
func (s *Store) chatRows(c *ui.Context, k Ink, a *FleetAgent, m *chatModel, w float32, rooms map[int]p7RowRoom) {
	s.readSteps(m, s.lookOf(a) == LookLog)
	pad := s.geo().chatPad
	sp := m.space()
	newest := 0
	if len(m.blocks) > 0 {
		newest = m.blocks[len(m.blocks)-1].Ordinal
	}
	before := 0.0 // when the turn above ended
	for _, id := range sp {
		id := id
		above := before
		if from, to := m.turnTimes(id); from > 0 {
			before = max(from, to)
		}
		rec := func(p *ui.Painter, r ui.Rect) {
			m.mu.Lock()
			if m.seen != nil {
				m.seen[id] = r
			}
			m.mu.Unlock()
		}
		b := m.loadedAt(id)
		if b == nil {
			ui.Box(c).Width(w + 2*pad).Height(float32(m.est)).Key("ph-" + itoa(id)).Draw(rec)
			continue
		}
		blk := *b
		f := id != newest || m.final
		blk.Final = &f
		row := ui.Column(c).Width(w+2*pad).Padding(0, pad).Key("turn-" + itoa(id)).Draw(rec).Children(func() {
			if line := chatTurnLine(above, blk.StartedAt); line != "" {
				chatTimeRule(c, k, "turn-at", line).Padding(12, 0, 0, 0)
			}
			s.chatTurnRoom(c, k, a, m, blk, w, id == sp[len(sp)-1], rooms[id])
			s.chatTurnEnd(c, k, blk)
		})
		m.measureChat(id, row)
	}
}
