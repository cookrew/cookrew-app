package app

import (
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// An agent's terminal in its full view (TerminalOverlay.tsx): the pane lives
// in cookrewd, this shows it. Its screen comes from the source's stream (a
// hello with the pane's size, a whole frame, then output) and what is typed
// goes back as keys. The pane has one size for every viewer; the one typing
// owns it (pane-size.ts), and a viewer whose pane was resized elsewhere
// yields to that size.

// ── colours (terminal-theme.ts, written once into term-themes.json) ──

//go:embed term-themes.json
var termThemeData []byte

type xtermTheme map[string]string

var termThemes = func() map[string]xtermTheme {
	var t map[string]xtermTheme
	if err := json.Unmarshal(termThemeData, &t); err != nil {
		panic(err)
	}
	return t
}()

// TermTheme is the terminal's colours for a skin, by day or at night.
func TermTheme(skin string, night bool) *termTheme {
	key := skin + "/day"
	if night {
		key = skin + "/night"
	}
	x, ok := termThemes[key]
	if !ok {
		x = termThemes["ink/day"]
	}
	col := func(name string) ui.Color {
		if v := x[name]; v != "" {
			return ui.Hex(v)
		}
		return ui.Color{}
	}
	th := &termTheme{
		Foreground: col("foreground"), Background: col("background"),
		Cursor: col("cursor"), CursorText: col("cursorAccent"),
		Selection: col("selectionBackground"), SelectionText: col("selectionForeground"),
	}
	for i, n := range []string{"black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
		"brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"} {
		th.Palette[i] = col(n)
	}
	return th
}

// ── Claude Code's cursor on paper (paper-cursor.ts) ──

var sgr = regexp.MustCompile(`\x1b\[([0-9;]*)m`)

const (
	whiteBG = "48;2;255;255;255"
	blackFG = "38;2;0;0;0"
)

// paperCursor draws a black-on-white cell the other way round, ink under
// paper text: Claude Code's own cursor, which is white on cream otherwise.
func paperCursor(chunk, skin string, night bool) string {
	if night || skin == "poi" || !strings.Contains(chunk, whiteBG) {
		return chunk
	}
	return sgr.ReplaceAllStringFunc(chunk, func(whole string) string {
		params := whole[2 : len(whole)-1]
		if !strings.Contains(params, whiteBG) {
			return whole
		}
		swapped := strings.Replace(strings.Replace(params, whiteBG, "48;2;45;42;32", 1), blackFG, "38;2;255;254;245", 1)
		return "\x1b[" + swapped + "m"
	})
}

// ── who sizes the pane (pane-size.ts) ──

const (
	ownFor       = 30 * time.Second // OWN_MS
	settleCheck  = time.Second      // SETTLE_CHECK_MS
	openClaimFor = 5 * time.Second  // OPEN_CLAIM_MS
)

type gridSize struct{ cols, rows int }

// ── one terminal shown ──

// liveTerm is an agent's terminal while its full view shows it.
type liveTerm struct {
	id    string
	night bool
	// skin is the palette it was opened with ("" for the app's own): a setup
	// screen wants its own (SetupScreen.tsx · PHOSPHOR, m17SetupScreen).
	skin   string
	src    source.Terminals
	input  func(string) // to the agent's terminal, in order
	Scr    screen
	Err    error
	cancel context.CancelFunc

	pr *io.PipeReader
	pw *io.PipeWriter

	mu        sync.Mutex
	usedAt    time.Time // when this viewer last typed: it owns the size for ownFor after
	pane      gridSize  // the pane's size, as its hellos say
	mine      gridSize  // what this view fits
	helloSeen bool
	settle    *time.Timer

	ctx  context.Context
	seed p4Seed // the live view's own history (p4_live_scroll.go)

	said     func(string) // what the view did, said under its head ("Copied"); nil: not said
	failed   func(error)  // why a paste or a drop here typed nothing, told from its own goroutine; nil: not told
	shell    bool         // a shell's: a press in it is a use of it (pressed)
	ran      bool         // a shell seen running in this view (shell_card.go · shellEnded)
	hasKeys  bool         // the view had the keyboard when last built; wantKeys: it takes it at the next
	wantKeys bool
	keysAt   string // where a shell's view last took the keyboard (shell_card.go · takesKeys)
}

// openTerm starts showing agent id's terminal. lastInput is when this window
// last typed into it: a view opened just after typing claims the size.
func openTerm(ctx context.Context, src source.Source, id string, k Ink, skin string, lastInput time.Time, typed chan<- termKeys, wake func()) *liveTerm {
	return openTermWith(ctx, src, id, k, skin, lastInput, typed, wake, newScreen)
}

func openTermWith(ctx context.Context, src source.Source, id string, k Ink, skin string, lastInput time.Time, typed chan<- termKeys, wake func(),
	mk func(*termConn, *termTheme, func()) (screen, error)) *liveTerm {
	ctx, cancel := context.WithCancel(ctx)
	pr, pw := io.Pipe()
	t := &liveTerm{id: id, night: k.Dark, skin: skin, src: src, cancel: cancel, pr: pr, pw: pw, ctx: ctx}
	if time.Since(lastInput) < openClaimFor {
		t.usedAt = time.Now()
	}
	t.input = func(data string) { typed <- termKeys{id: id, data: data} }
	t.Scr, t.Err = mk((*termConn)(t), TermTheme(skin, k.Dark), wake)
	if t.Err != nil {
		cancel()
		return t
	}
	t.p4SeedBeats()
	go src.Attach(ctx, id, source.PtyStream{OnHello: t.hello, OnData: t.data})
	go t.p4SeedLoop()
	return t
}

func (t *liveTerm) Close() {
	t.cancel()
	t.pw.Close()
	if t.Scr != nil {
		t.Scr.Close()
	}
}

func (t *liveTerm) owns() bool { return time.Since(t.usedAt) < ownFor }

func (t *liveTerm) data(chunk string) {
	// A seed is refused at another width or under a reader scrolled up (p4_live_scroll.go).
	t.mu.Lock()
	take, nonce, seed := t.p4Admit(chunk)
	t.mu.Unlock()
	if !take {
		return
	}
	chunk = paperCursor(chunk, t.skin, t.night)
	if f, ok := t.Scr.(streamFilter); ok {
		chunk = f.Filter(chunk) // the desktop's terminal keeps the pointer (live_mouse.go)
	}
	t.pw.Write([]byte(chunk))
	if seed {
		t.mu.Lock()
		t.p4Landed(nonce)
		t.mu.Unlock()
	}
}

// hello takes the pane's size: the screen takes it before the frame drawn
// at it. A resize from elsewhere that stays settled is yielded to; on an
// attach, an owner whose view fits another size asks for its own.
func (t *liveTerm) hello(h source.Hello) {
	if h.Cols <= 0 || h.Rows <= 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if h.Stream != "" {
		t.seed.stream = h.Stream
	}
	if t.pane.cols > 0 && h.Cols != t.pane.cols {
		defer t.p4Widened() // after the pane's new size is taken
	}
	t.pane = gridSize{h.Cols, h.Rows}
	if t.Scr != nil {
		t.Scr.Resize(h.Cols, h.Rows)
	}
	if t.settle != nil {
		t.settle.Stop()
	}
	if h.Resized {
		t.settle = time.AfterFunc(settleCheck, func() {
			t.mu.Lock()
			defer t.mu.Unlock()
			if t.pane != t.mine {
				t.usedAt = time.Time{} // another viewer sized it: theirs now
			}
		})
		return
	}
	t.helloSeen = true
	if !t.owns() {
		return
	}
	t.settle = time.AfterFunc(400*time.Millisecond, t.claim)
}

// claim asks the pane for this view's size.
func (t *liveTerm) claim() {
	t.mu.Lock()
	mine, pane := t.mine, t.pane
	t.mu.Unlock()
	if mine.cols > 0 && mine != pane {
		t.src.Resize(context.Background(), t.id, mine.cols, mine.rows)
	}
}

// screen draws a terminal: MyGo's (libghostty-vt) where it runs, the cell
// grid of term_grid.go in a browser. The pane sizes it (ResizeByConn).
type screen interface {
	View(c *ui.Context, label string) ui.Element
	Resize(cols, rows int)
	Size() (cols, rows int)
	Text() string
	Close()
}

// streamFilter is a screen that takes the pane's stream changed (live_mouse.go).
type streamFilter interface {
	Filter(chunk string) string
}

// touch is a press in the view: it is this viewer's for ownFor, as a key's
// (Write) is, and the pane takes its size.
func (t *liveTerm) touch() {
	t.mu.Lock()
	claim := !t.owns()
	t.usedAt = time.Now()
	t.mu.Unlock()
	if claim {
		go t.claim()
	}
}

// pressed is a press in a view that may be a phone's: a shell's takes the size, as opening it does;
// an agent's pane keeps the desk's, which a finger scrolling through it must not narrow.
func (t *liveTerm) pressed() {
	if t.shell {
		t.touch()
	}
}

// termConn is the terminal's Conn: it reads the pane's screen and writes keys.
type termConn liveTerm

func (c *termConn) Read(p []byte) (int, error) { return c.pr.Read(p) }

func (c *termConn) Write(p []byte) (int, error) {
	t := (*liveTerm)(c)
	t.mu.Lock()
	claim := !t.owns()
	t.usedAt = time.Now()
	t.seed.up = 0 // typing brings the view to its foot
	t.mu.Unlock()
	if claim {
		go t.claim()
	}
	t.input(string(p))
	return len(p), nil
}

func (c *termConn) Close() error { return c.pr.Close() }

// Resize is the size the view fits; the pane takes it while this view owns it.
func (c *termConn) Resize(cols, rows int) error {
	t := (*liveTerm)(c)
	t.mu.Lock()
	t.mine = gridSize{cols, rows}
	owns, seen := t.owns(), t.helloSeen
	t.mu.Unlock()
	if owns && seen {
		go t.claim()
	}
	return nil
}

// termKeys is a batch of keys for a terminal; Store sends them in order. done, when
// set, hears how the write went; such a batch is never joined to another.
type termKeys struct {
	id, data string
	done     func(error)
}

// runKeys sends what is typed, in order, one batch at a time, joining
// batches that wait (raw-input-queue.ts: one lane per terminal) — but never
// across the lane's boundaries (p2KeysGoAlone): an Enter's chunk and a lone
// Esc leave as writes of their own, however many keys wait behind them.
func runKeys(ctx context.Context, src source.Source, in <-chan termKeys) {
	// held was taken from the lane but could not join the batch before it: the next batch's start.
	var held *termKeys
	for {
		var k termKeys
		if held != nil {
			k, held = *held, nil
		} else {
			select {
			case <-ctx.Done():
				return
			case k = <-in:
			}
		}
	more:
		for !p2KeysGoAlone(k.data) && k.done == nil {
			select {
			case next := <-in:
				if next.id != k.id || p2KeysGoAlone(next.data) || next.done != nil {
					held = &next
					break more
				}
				k.data += next.data
			default:
				break more
			}
		}
		err := src.Input(ctx, k.id, k.data)
		if k.done != nil {
			k.done(err)
		}
	}
}
