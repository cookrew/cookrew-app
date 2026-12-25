//go:build !js && !android && !ios

package app

import (
	"bytes"

	"github.com/egoist/mygo/plugins/terminal"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// On the desktop the screen is MyGo's terminal (libghostty-vt), the pane its Conn.
type ghostty struct {
	t    *terminal.Terminal
	font float32
	// setup is the Setup line's screen (its own palette and grid, left as the plugin draws it); the
	// rest are transparent over p2_term_ground.go's ground, at xterm's cell width.
	setup               bool
	pad                 terminal.Padding
	ground              ui.Color
	scale, cellK, lineK float32
	conn                *termConn
	mouse               liveMouse // the stream's mouse modes, kept from the terminal (live_mouse.go)
}

func newScreen(conn *termConn, theme *termTheme, _ func()) (screen, error) {
	font, pad := float32(13), terminal.Padding{X: 10, Y: 8}
	// The Setup line's screen is SetupScreen.tsx's: 12px type, .cr-routing-screen's padding.
	if conn.skin == m17SetupScreen {
		font, pad = m17SetupBase, terminal.Padding{X: m17SetupPadX, Y: m17SetupPadY}
	}
	setup := conn.skin == m17SetupScreen
	cellK, lineK := float32(0), float32(0)
	if !setup {
		adv, line := p2Metrics(font)
		cellK, lineK = p2CellWidth(adv, 1), p2LineHeight(line, 1)
	}
	g := &ghostty{font: font, setup: setup, pad: pad, ground: theme.Background, scale: 1, cellK: cellK, lineK: lineK, conn: conn}
	t, err := terminal.New(terminal.Options{
		Conn:            conn,
		ResizeByConn:    true,
		Font:            terminal.Font{Family: Mono, Size: font, CellWidth: cellK, LineHeight: lineK},
		Theme:           pluginTheme(theme),
		MinimumContrast: 4.5,
		Padding:         pad,
		Transparent:     !setup,
		// Files dropped on the pane: their quoted paths as one bracketed paste the agent reads them
		// from (AttachButton.tsx · attachFilesToTerminal), not the widget's own bare typing.
		// A paste with pictures in it: they go to the agent's machine as files, their paths pasted
		// (AttachButton.tsx · pasteClipboardImages); words paste as words.
		OnPaste: func(d transfer.Data) bool {
			var images [][]byte
			for _, item := range d.Items() {
				if b, err := item.Read(transfer.PNG); err == nil && len(b) > 0 {
					images = append(images, b)
				}
			}
			if len(images) == 0 {
				return false
			}
			conn.pasteImages(images)
			return true
		},
		OnDrop: func(paths []string) bool {
			conn.dropFiles(paths)
			return true
		},
		// A selection is copied as the drag ends, as TerminalOverlay.tsx's onSelectionChange does.
		CopyOnSelect: terminal.CopyOnSelectClipboard,
		// The wheel goes to the pane as herdr asked for it (live_mouse.go). Otherwise the pane's
		// history lives at the other end: the wheel waits for a seed of it (p4_live_scroll.go).
		OnScroll: func(rows int) bool {
			// Through the terminal's own queue, as its keys and its wheel reports went: in order,
			// and never blocking the window on a slow pane.
			if w := g.mouse.wheel(rows); w != "" && g.t != nil {
				g.t.Send([]byte(w))
				return true
			}
			return (*liveTerm)(conn).p4Wheel(rows)
		},
		// ⌘K: the pane's own program clears, as for its ⌃L. Cleared here alone, the pane's next
		// output, addressed to the rows of a screen still full there, landed in the wrong places.
		OnClear: func(terminal.Clear) bool {
			conn.Write([]byte("\x0c"))
			return true
		},
	})
	if err != nil {
		return nil, err
	}
	g.t = t
	return g, nil
}

// Filter keeps the stream's mouse modes from the terminal (live_mouse.go).
func (g *ghostty) Filter(chunk string) string { return g.mouse.Filter(chunk) }

// SetFont is the size this pane draws at (a setup screen's fitted one).
func (g *ghostty) SetFont(size float32) {
	if size == g.font {
		return
	}
	g.font = size
	g.t.SetFont(terminal.Font{Family: Mono, Size: size, CellWidth: g.cellK, LineHeight: g.lineK})
}

func (g *ghostty) View(c *ui.Context, label string) ui.Element {
	g.fitCells()
	// A press is this viewer's use of the pane, as a key is: no mouse report says so now.
	return terminal.View(c, g.t).Fill().Label(label).ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			(*liveTerm)(g.conn).touch()
		}
	})
}
func (g *ghostty) Resize(cols, rows int) { g.t.Resize(cols, rows) }
func (g *ghostty) Size() (int, int)      { return g.t.Size() }
func (g *ghostty) Text() string          { return g.t.Text() }
func (g *ghostty) Close()                { g.t.Close() }

// HistoryRows is how many rows the view can scroll up to: none on the
// alternate screen (History is nil there, as xterm's buffer is 'alternate'),
// otherwise the main screen's rows above the cursor's line — History stops at
// the cursor, so this is the scrollback plus the screen's rows over the cursor.
func (g *ghostty) HistoryRows() int {
	return bytes.Count(g.t.History(), []byte("\n"))
}

// pluginTheme is the app's colours as the terminal plugin's (ghostty is the desktop's screen).
func pluginTheme(t *termTheme) *terminal.Theme {
	if t == nil {
		return terminal.DarkTheme()
	}
	return &terminal.Theme{
		Foreground: t.Foreground, Background: t.Background,
		Cursor: t.Cursor, CursorText: t.CursorText,
		Selection: t.Selection, SelectionText: t.SelectionText,
		Search: t.Search, SearchText: t.SearchText, SearchSelected: t.SearchSelected, SearchSelectedText: t.SearchSelectedText,
		Palette: t.Palette,
	}
}
