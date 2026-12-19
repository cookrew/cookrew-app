package app

import (
	"context"
	"image/color"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	uv "github.com/charmbracelet/ultraviolet"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/vt"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// A terminal drawn as a grid of cells, for the browser, where MyGo's
// terminal does not run: a pure-Go emulator (charmbracelet/x/vt) reads the
// pane's stream, and each row is one RichText of its runs over the runs'
// backgrounds. Keys are the emulator's to encode (it knows the program's
// cursor-key mode), and go to the pane as a Conn's writes. It is built on
// the desktop too, so that it is tested there.

const (
	gridFont = 13.0
	gridLine = 1.2
	gridPadX = 10.0
	gridPadY = 8.0
)

type grid struct {
	emu   *vt.SafeEmulator
	conn  *termConn
	theme *termTheme
	wake  func()
	// font is the type's size: base unless a pane fits a smaller one
	// (SetupScreen.tsx · shrunkFontSize).
	font, base float32
	// The room around the cells: the app's 10/8 all round, or the Setup line's
	// .cr-routing-screen (6px 0 6px 8px).
	padL, padR, padY float32

	// cells guards the emulator's buffer: CellAt hands out pointers into it.
	cells   sync.RWMutex
	closing atomic.Bool

	mu     sync.Mutex
	scroll int // rows scrolled back from the bottom
	fit    gridSize
	done   chan struct{}
}

func newGrid(conn *termConn, theme *termTheme, wake func()) *grid {
	g := &grid{emu: vt.NewSafeEmulator(80, 24), conn: conn, theme: theme, wake: wake, font: gridFont, base: gridFont,
		padL: gridPadX, padR: gridPadX, padY: gridPadY, done: make(chan struct{})}
	// The Setup line's screen is SetupScreen.tsx's: 12px type in its own padding.
	if conn.skin == m17SetupScreen {
		g.font, g.base = m17SetupBase, m17SetupBase
		g.padL, g.padR, g.padY = m17SetupPadX, 0, m17SetupPadY
	}
	g.emu.SetScrollbackSize(5000)
	// The pane's output into the emulator.
	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, err := conn.Read(buf)
			if n > 0 && !g.closing.Load() {
				g.cells.Lock()
				g.emu.Write(buf[:n])
				g.cells.Unlock()
				if wake != nil {
					wake()
				}
			}
			if err != nil {
				return
			}
		}
	}()
	// What the emulator sends (keys, and answers to the program's questions) to the pane.
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := g.emu.Read(buf)
			if g.closing.Load() {
				// Closed from here: vt's Close and a blocked Read race on its flag.
				g.emu.Emulator.Close()
				return
			}
			if n > 0 {
				conn.Write(append([]byte(nil), buf[:n]...))
			}
			if err != nil {
				return
			}
		}
	}()
	return g
}

func (g *grid) Resize(cols, rows int) {
	g.cells.Lock()
	defer g.cells.Unlock()
	g.emu.Resize(cols, rows)
}

func (g *grid) Size() (int, int) {
	g.cells.RLock()
	defer g.cells.RUnlock()
	return g.emu.Width(), g.emu.Height()
}

// Close wakes the reader of the emulator's input, which closes it.
func (g *grid) Close() {
	if g.closing.Swap(true) {
		return
	}
	g.emu.SendText(" ")
}

// Text is the screen's text, a line a row, without trailing spaces.
func (g *grid) Text() string {
	var b strings.Builder
	w, h := g.Size()
	g.cells.RLock()
	defer g.cells.RUnlock()
	for y := 0; y < h; y++ {
		var line strings.Builder
		for x := 0; x < w; x++ {
			if c := g.emu.CellAt(x, y); c != nil && c.Width > 0 {
				line.WriteString(c.Content)
			} else if c != nil && c.Width == 0 {
				continue
			} else {
				line.WriteByte(' ')
			}
		}
		b.WriteString(strings.TrimRight(line.String(), " "))
		b.WriteByte('\n')
	}
	return b.String()
}

// colorOf is a cell's colour: the theme's palette for the 16, xterm's cube
// and greys for the rest of the 256, and true colours as they are.
func (g *grid) colorOf(c color.Color, fallback ui.Color) ui.Color {
	switch v := c.(type) {
	case nil:
		return fallback
	case ansi.BasicColor:
		return g.theme.Palette[int(v)&15]
	case ansi.IndexedColor:
		i := int(v)
		if i < 16 {
			return g.theme.Palette[i]
		}
		if i < 232 {
			i -= 16
			step := func(n int) uint8 {
				if n == 0 {
					return 0
				}
				return uint8(55 + n*40)
			}
			return ui.RGB(step(i/36), step(i/6%6), step(i%6))
		}
		l := uint8(8 + (i-232)*10)
		return ui.RGB(l, l, l)
	default:
		r, gg, b, _ := c.RGBA()
		return ui.RGB(uint8(r>>8), uint8(gg>>8), uint8(b>>8))
	}
}

type gridRun struct {
	text   string
	x, w   int // in cells
	fg, bg ui.Color
	hasBG  bool
	bold   bool
	italic bool
	under  bool
	strike bool
}

// runs reads row y (negative: the scrollback's, -1 its newest) as runs of one style.
func (g *grid) runs(y, cols int) []gridRun {
	var out []gridRun
	cellAt := func(x int) *uv.Cell {
		if y >= 0 {
			return g.emu.CellAt(x, y)
		}
		return g.emu.ScrollbackCellAt(x, g.emu.ScrollbackLen()+y)
	}
	for x := 0; x < cols; x++ {
		c := cellAt(x)
		if c != nil && c.Width == 0 {
			continue // the right half of a wide character
		}
		text, width := " ", 1
		st := uv.Style{}
		if c != nil {
			st = c.Style
			if c.Content != "" {
				text = c.Content
			}
			width = max(1, c.Width)
		}
		fg := g.colorOf(st.Fg, g.theme.Foreground)
		bg := g.colorOf(st.Bg, g.theme.Background)
		hasBG := st.Bg != nil
		if st.Attrs&uv.AttrReverse != 0 {
			fg, bg, hasBG = bg, fg, true
		}
		if st.Attrs&uv.AttrFaint != 0 {
			fg = fg.Alpha(0.6)
		}
		if st.Attrs&uv.AttrConceal != 0 {
			text = strings.Repeat(" ", width)
		}
		r := gridRun{text: text, x: x, w: width, fg: fg, bg: bg, hasBG: hasBG,
			bold: st.Attrs&uv.AttrBold != 0, italic: st.Attrs&uv.AttrItalic != 0,
			under: st.Underline != 0, strike: st.Attrs&uv.AttrStrikethrough != 0}
		if n := len(out); n > 0 {
			p := &out[n-1]
			if p.fg == r.fg && p.bg == r.bg && p.hasBG == r.hasBG && p.bold == r.bold && p.italic == r.italic && p.under == r.under && p.strike == r.strike && width == 1 && !strings.ContainsAny(p.text, "\u3000") {
				p.text += text
				p.w += width
				continue
			}
		}
		out = append(out, r)
	}
	return out
}

func (g *grid) View(c *ui.Context, label string) ui.Element {
	size := g.font
	if size <= 0 {
		size = g.base
	}
	cw, _ := c.MeasureText(0, ui.Span{Text: "MMMMMMMMMM", Font: Mono, Size: size})
	cw /= 10
	rh := float32(size * gridLine)
	cols, rows := g.Size()
	// One read of the screen for the frame: its rows' runs and the cursor.
	g.cells.RLock()
	sb := g.emu.ScrollbackLen()
	g.mu.Lock()
	g.scroll = min(max(g.scroll, 0), sb)
	scroll := g.scroll
	g.mu.Unlock()
	cur := g.emu.CursorPosition()
	hidden := g.emu.CursorHidden()
	screen := make([][]gridRun, rows)
	for row := range screen {
		screen[row] = g.runs(row-scroll, cols)
	}
	g.cells.RUnlock()
	el := ui.Box(c).Fill().Background(g.theme.Background).Clip().Focusable().Label(label).
		Draw(func(p *ui.Painter, r ui.Rect) {
			// The size this view fits, for the pane (it takes it while this viewer owns it).
			fit := gridSize{max(2, int((r.W-g.padL-g.padR)/cw)), max(1, int((r.H-2*g.padY)/rh))}
			g.mu.Lock()
			changed := fit != g.fit
			g.fit = fit
			g.mu.Unlock()
			if changed {
				g.conn.Resize(fit.cols, fit.rows)
			}
		}).
		HandleInput(func(ev ui.InputEvent) bool {
			if ev.Kind == ui.InputCommand && ev.Text == "paste" {
				return g.paste(c.Services())
			}
			return g.input(ev, rh)
		}).
		Children(func() {
			for row := 0; row < rows; row++ {
				y := row - scroll
				runs := screen[row]
				top := g.padY + float32(row)*rh
				showCursor := scroll == 0 && y == cur.Y && !hidden
				ui.Box(c).Absolute().Left(g.padL).Top(top).Size(float32(cols)*cw, rh).Draw(func(p *ui.Painter, r ui.Rect) {
					for _, run := range runs {
						if run.hasBG {
							p.Fill(ui.Rect{X: r.X + float32(run.x)*cw, Y: r.Y, W: float32(run.w) * cw, H: rh}, run.bg, 0)
						}
					}
					if showCursor {
						p.Fill(ui.Rect{X: r.X + float32(cur.X)*cw, Y: r.Y, W: cw, H: rh}, g.theme.Cursor, 0)
					}
				}).Children(func() {
					spans := make([]ui.Span, 0, len(runs))
					for _, run := range runs {
						fg := run.fg
						if showCursor && run.x <= cur.X && cur.X < run.x+run.w && run.w == 1 && len(run.text) == 1 {
							fg = g.theme.CursorText
						}
						weight := 400
						if run.bold {
							weight = 700
						}
						spans = append(spans, ui.Span{Text: run.text, Font: Mono, Size: size, Weight: weight, Italic: run.italic, Color: fg, Underline: run.under, Strikethrough: run.strike})
					}
					ui.RichText(c, spans...).NoWrap().LineHeight(gridLine)
				})
			}
		})
	// Files dropped on it: their bytes saved on the agents' machine and the paths pasted
	// (AttachButton.tsx · attachFilesToTerminal with dropped-files.ts · pathsForFiles).
	if files := el.DroppedFiles(); len(files) > 0 {
		g.conn.dropFiles(files)
	}
	return el
}

// SetFont is the size this pane draws at (a setup screen's fitted one).
func (g *grid) SetFont(size float32) {
	g.mu.Lock()
	g.font = size
	g.mu.Unlock()
}

// paste is the pane's Paste (TerminalOverlay · xterm's paste, AttachButton.tsx ·
// pasteClipboardImages): pictures, the page's own (paste_pictures.go) or the clipboard's, go to the
// agents' machine as files and their paths are pasted; words paste as words, bracketed when the
// program asked for that.
func (g *grid) paste(svc ui.Services) bool {
	if PastedPictures != nil {
		if read := PastedPictures(); read != nil {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				pictures, err := read(ctx)
				if err != nil {
					return
				}
				images := make([][]byte, 0, len(pictures))
				for _, p := range pictures {
					images = append(images, p.Data)
				}
				g.conn.pasteImages(images)
			}()
			return true
		}
	}
	var images [][]byte
	for _, item := range svc.ReadClipboardData(transfer.PNG).Items() {
		if b, err := item.Read(transfer.PNG); err == nil && len(b) > 0 {
			images = append(images, b)
		}
	}
	if len(images) > 0 {
		g.conn.pasteImages(images)
		return true
	}
	if text := svc.ReadClipboard(); text != "" {
		g.toBottom()
		g.emu.Paste(text)
	}
	return true
}

// input types keys and text into the pane, and scrolls the scrollback.
func (g *grid) input(ev ui.InputEvent, rh float32) bool {
	switch ev.Kind {
	case ui.InputText:
		g.toBottom()
		g.emu.SendText(ev.Text)
		return true
	case ui.InputScroll:
		g.mu.Lock()
		g.scroll -= int(ev.DY / rh)
		g.mu.Unlock()
		return true
	case ui.InputKeyDown:
		if ev.Mods&ui.Super != 0 {
			return false // the app's and the browser's shortcuts
		}
		k, ok := uvKey(ev.Key)
		if !ok {
			return false
		}
		var mod uv.KeyMod
		if ev.Mods&ui.Ctrl != 0 {
			mod |= uv.ModCtrl
		}
		if ev.Mods&ui.Alt != 0 {
			mod |= uv.ModAlt
		}
		if ev.Mods&ui.Shift != 0 {
			mod |= uv.ModShift
		}
		// A letter without Ctrl or Alt comes as text.
		if k >= 'a' && k <= 'z' && mod&(uv.ModCtrl|uv.ModAlt) == 0 {
			return false
		}
		g.toBottom()
		g.emu.SendKey(uv.KeyPressEvent{Code: k, Mod: mod})
		return true
	}
	return false
}

func (g *grid) toBottom() {
	g.mu.Lock()
	g.scroll = 0
	g.mu.Unlock()
}

// uvKey names a key as the emulator does.
func uvKey(k ui.Key) (rune, bool) {
	switch k {
	case ui.KeyEnter:
		return uv.KeyEnter, true
	case ui.KeyTab:
		return uv.KeyTab, true
	case ui.KeyBackspace:
		return uv.KeyBackspace, true
	case ui.KeyEscape:
		return uv.KeyEscape, true
	case ui.KeyDelete:
		return uv.KeyDelete, true
	case ui.KeyInsert:
		return uv.KeyInsert, true
	case ui.KeyHome:
		return uv.KeyHome, true
	case ui.KeyEnd:
		return uv.KeyEnd, true
	case ui.KeyPageUp:
		return uv.KeyPgUp, true
	case ui.KeyPageDown:
		return uv.KeyPgDown, true
	case ui.KeyUp:
		return uv.KeyUp, true
	case ui.KeyDown:
		return uv.KeyDown, true
	case ui.KeyLeft:
		return uv.KeyLeft, true
	case ui.KeyRight:
		return uv.KeyRight, true
	}
	if k >= ui.KeyF1 && k <= ui.KeyF12 {
		return uv.KeyF1 + rune(k-ui.KeyF1), true
	}
	if k >= ui.KeyA && k <= ui.KeyZ {
		return 'a' + rune(k-ui.KeyA), true
	}
	return 0, false
}
