package app

import (
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// P4 · A5: THE LIVE VIEW SCROLLS ITS OWN COPY OF THE PANE'S HISTORY
// (live-scroll.ts, TerminalOverlay.tsx · installLocalScroll; main pty:seed).
// herdr repaints its screen in place on the alternate screen, which keeps no
// scrollback, so a viewer has nothing to scroll; the wheel would ask the pane
// to scroll and wait for each repaint. Instead the view asks for a seed — the
// pane's history above the screen, one ANSI frame down its own stream, ending
// in OSC 777 'cookrew-seed;<nonce>;<cols>' — and scrolls that locally.
//
// As the renderer: asked when the view has none (or lost it: a replay put it
// back on the alternate screen, a width change reflowed it), on a tick while
// at the foot, again 1.2 s and (if still stale) 4 s after a width change, and
// at once when the wheel finds no history (the wheel then waits for it). A
// seed built at another width is refused and asked again; one arriving while
// the reader is scrolled up is refused, to keep their place (but taken for 8 s
// after a width change). Three refusals before any seed landed: the pane
// keeps the wheel. activity.scrollBase is null on every turn the tracker
// writes, so — as in the renderer — a size of history plays no part.

const p4SeedMark = "\x1b]777;cookrew-seed;"

var (
	p4SeedTimeout   = 5 * time.Second // live-scroll.ts · SEED_TIMEOUT_MS
	p4ResizeAsk     = [2]time.Duration{1200 * time.Millisecond, 4 * time.Second}
	p4ResizeTake    = 8 * time.Second // RESIZE_TAKE_MS
	p4SeedRefresh   = 3 * time.Second // TerminalOverlay · refreshMs (desktop; 8 s remote)
	p4SeedRefreshRm = 8 * time.Second
)

// p4Histories is a screen that can say how many rows of history it holds
// above its screen (MyGo's terminal; the browser's grid keeps none).
type p4Histories interface {
	HistoryRows() int
}

// p4Seed is the live view's seeding state (live-scroll.ts · installLocalScroll). t.mu guards it.
type p4Seed struct {
	// The beats, read once when the view opens.
	timeout, take, refresh time.Duration
	ask                    [2]time.Duration

	unsupported bool
	refusals    int
	inFlight    string
	lastAsk     time.Time
	seeded      bool
	seededCols  int
	landed      bool
	up          int // rows the reader scrolled up from the foot
	widthAt     time.Time
	stream      string
	timers      []*time.Timer
}

// p4SeedBeats takes the beats for a view opening now.
func (t *liveTerm) p4SeedBeats() {
	t.seed.timeout, t.seed.take, t.seed.ask, t.seed.refresh = p4SeedTimeout, p4ResizeTake, p4ResizeAsk, t.p4Refresh()
}

// p4SeedLines is how much history a seed carries (TerminalOverlay · lines).
func (t *liveTerm) p4SeedLines() int {
	if _, remote := t.src.(*source.Remote); remote {
		return 400
	}
	return 1000
}

func (t *liveTerm) p4Refresh() time.Duration {
	if _, remote := t.src.(*source.Remote); remote {
		return p4SeedRefreshRm
	}
	return p4SeedRefresh
}

// p4History is the screen's history rows; -1 when it cannot say (no seeding).
func (t *liveTerm) p4History() int {
	if h, ok := t.Scr.(p4Histories); ok {
		return h.HistoryRows()
	}
	return -1
}

// p4Stale is live-scroll.ts · stale. t.mu held.
func (t *liveTerm) p4Stale(history int) bool {
	s := &t.seed
	wiped := s.landed && history == 0
	return !s.seeded || wiped || s.seededCols != t.pane.cols
}

// p4Ask is live-scroll.ts · ask. t.mu held.
func (t *liveTerm) p4Ask() {
	s := &t.seed
	if s.inFlight != "" && time.Since(s.lastAsk) > s.timeout {
		s.inFlight = "" // an answer that never came expires
	}
	seeds, ok := t.src.(source.Seeds)
	if !ok || t.p4History() < 0 {
		s.unsupported = true
	}
	if s.unsupported || s.inFlight != "" || t.ctx.Err() != nil {
		return
	}
	nonce := strconv.FormatInt(time.Now().UnixMilli(), 36) + "-" + strconv.FormatUint(rand.Uint64()%(36*36*36*36*36*36), 36)
	s.inFlight, s.lastAsk = nonce, time.Now()
	id, stream, lines, ctx := t.id, s.stream, t.p4SeedLines(), t.ctx
	go func() {
		ok, err := seeds.Seed(ctx, id, stream, nonce, lines)
		t.mu.Lock()
		defer t.mu.Unlock()
		if err != nil {
			if s.inFlight == nonce {
				s.inFlight = ""
			}
			return
		}
		if ok {
			s.refusals = 0
			return
		}
		if s.inFlight == nonce {
			s.inFlight = ""
		}
		// Never seeded and the backend said no three times running: the pane keeps the wheel.
		if s.refusals++; !s.seeded && s.refusals >= 3 {
			s.unsupported = true
		}
	}()
}

// p4SeedOf reads a chunk's seed marker: its nonce and the width it was built at (0: none said).
func p4SeedOf(chunk string) (nonce string, cols int, ok bool) {
	at := strings.LastIndex(chunk, p4SeedMark)
	if at < 0 {
		return "", 0, false
	}
	rest := chunk[at+len(p4SeedMark):]
	if end := strings.IndexByte(rest, '\x07'); end >= 0 {
		rest = rest[:end]
	}
	fields := strings.Split(rest, ";")
	if len(fields) > 1 {
		if n, err := strconv.Atoi(fields[1]); err == nil && n > 0 {
			cols = n
		}
	}
	return fields[0], cols, true
}

// p4Admit is live-scroll.ts · admit, and the marker's landing after it: false
// drops the chunk. t.mu held.
func (t *liveTerm) p4Admit(chunk string) (take bool, nonce string, seed bool) {
	nonce, cols, ok := p4SeedOf(chunk)
	if !ok {
		return true, "", false
	}
	s := &t.seed
	if cols != 0 && cols != t.pane.cols {
		// Built for another width: ask again, at the next tick, at this one.
		s.inFlight, s.lastAsk = "", time.Time{}
		return false, "", true
	}
	if time.Since(s.widthAt) >= s.take && s.up > 0 && t.p4History() > 0 {
		// Scrolled up: keep the reader's place; ask again once they are back.
		s.inFlight = ""
		return false, "", true
	}
	return true, nonce, true
}

// p4Landed is the marker parsed: history in the scrollback, the screen live. t.mu held.
func (t *liveTerm) p4Landed(nonce string) {
	s := &t.seed
	if nonce == s.inFlight {
		s.inFlight = ""
	}
	s.seeded, s.seededCols, s.landed, s.up = true, t.pane.cols, true, 0
}

// p4Wheel is the view's wheel before the terminal scrolls (terminal.Options.OnScroll),
// rows negative up: with no history yet it waits for a seed; else the terminal
// scrolls its own, and where the reader is is kept.
func (t *liveTerm) p4Wheel(rows int) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.seed.unsupported {
		return false
	}
	history := t.p4History()
	if history <= 0 {
		t.p4Ask()
		return true
	}
	t.seed.up = min(max(t.seed.up-rows, 0), history)
	return false
}

// p4Widened is a hello at another width: ask at the first beat, again at the
// second if the history is still stale. t.mu held.
func (t *liveTerm) p4Widened() {
	s := &t.seed
	s.widthAt = time.Now()
	for _, old := range s.timers {
		old.Stop()
	}
	s.timers = s.timers[:0]
	for i, after := range s.ask {
		s.timers = append(s.timers, time.AfterFunc(after, func() {
			t.mu.Lock()
			defer t.mu.Unlock()
			if t.ctx.Err() != nil {
				return
			}
			if i == 0 {
				t.seed.inFlight = "" // an answer still on its way was read at the old width
				t.p4Ask()
			} else if t.p4Stale(t.p4History()) {
				t.p4Ask()
			}
		}))
	}
}

// p4SeedLoop is live-scroll.ts' interval: while stale and at the foot, ask, at
// most once a refresh.
func (t *liveTerm) p4SeedLoop() {
	t.mu.Lock()
	refresh := t.seed.refresh
	t.mu.Unlock()
	every := max(500*time.Millisecond, refresh/2)
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-t.ctx.Done():
			t.mu.Lock()
			for _, old := range t.seed.timers {
				old.Stop()
			}
			t.mu.Unlock()
			return
		case <-tick.C:
		}
		t.mu.Lock()
		if t.pane.cols > 0 && t.seed.up == 0 && !t.seed.unsupported && t.p4Stale(t.p4History()) && time.Since(t.seed.lastAsk) >= refresh {
			t.p4Ask()
		}
		t.mu.Unlock()
	}
}

// p4SeedString is the marker a seed ends with (tests).
func p4SeedString(nonce string, cols int) string {
	return fmt.Sprintf("%s%s;%d\x07", p4SeedMark, nonce, cols)
}
