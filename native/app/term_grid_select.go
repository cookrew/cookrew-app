package app

import (
	"strings"
	"unicode"

	uv "github.com/charmbracelet/ultraviolet"
	"github.com/egoist/mygo/ui"
)

// THE GRID'S SELECTION. A mouse drags over the cells, twice for a word and thrice for a line, and
// what it leaves selected is copied, as on the desktop's terminal; a finger holds a word, whose menu
// copies it. Rows count from the oldest line of the history, so a selection stays on its words
// while output scrolls them up.

// gridSel is the cells between an anchor and a head, both in it.
type gridSel struct {
	on             bool
	ax, ay, hx, hy int
}

// ordered is the selection's first and last cell.
func (s gridSel) ordered() (x0, y0, x1, y1 int) {
	if s.ay > s.hy || s.ay == s.hy && s.ax > s.hx {
		return s.hx, s.hy, s.ax, s.ay
	}
	return s.ax, s.ay, s.hx, s.hy
}

// row is the selected cells of a row cols wide: from the first up to, not with, the second.
func (s gridSel) row(y, cols int) (from, to int, ok bool) {
	if !s.on {
		return 0, 0, false
	}
	x0, y0, x1, y1 := s.ordered()
	if y < y0 || y > y1 {
		return 0, 0, false
	}
	from, to = 0, cols
	if y == y0 {
		from = x0
	}
	if y == y1 {
		to = min(cols, x1+1)
	}
	return from, to, from < to
}

// hist is how many rows of history stand over the screen: none for a full-screen program. cells held.
func (g *grid) hist() int {
	if g.emu.Emulator.IsAltScreen() {
		return 0
	}
	return g.emu.Emulator.ScrollbackLen()
}

// cellAbs is the cell at column x of row y, rows counted from the oldest of the history. cells held.
func (g *grid) cellAbs(x, y int) *uv.Cell {
	if h := g.hist(); y >= h {
		return g.emu.Emulator.CellAt(x, y-h)
	}
	return g.emu.Emulator.ScrollbackCellAt(x, y)
}

// cellUnder is the column and row under a point of the view, kept to the cells. cells and mu held.
func (g *grid) cellUnder(x, y float32) (col, row int) {
	cols, rows := g.emu.Emulator.Width(), g.emu.Emulator.Height()
	if g.cw <= 0 || g.rh <= 0 {
		return 0, 0
	}
	col = min(max(int((x-g.padL)/g.cw), 0), cols-1)
	line := min(max(int((y-g.padY)/g.rh), 0), rows-1)
	return col, max(0, g.hist()-g.scroll+line)
}

// selectAt begins a selection where it was pressed: a cell, its word (two clicks) or its line (three).
// A lone click only drops the selection there was; its drag then makes one.
func (g *grid) selectAt(x, y float32, clicks int) {
	g.cells.RLock()
	defer g.cells.RUnlock()
	g.mu.Lock()
	defer g.mu.Unlock()
	col, row := g.cellUnder(x, y)
	cols := g.emu.Emulator.Width()
	g.sel = gridSel{ax: col, ay: row, hx: col, hy: row}
	switch {
	case clicks == 2:
		from, to := col, col
		for from > 0 && g.wordCell(from-1, row) && g.wordCell(col, row) {
			from--
		}
		for to < cols-1 && g.wordCell(to+1, row) && g.wordCell(col, row) {
			to++
		}
		g.sel = gridSel{on: g.wordCell(col, row), ax: from, ay: row, hx: to, hy: row}
	case clicks > 2:
		g.sel = gridSel{on: true, ax: 0, ay: row, hx: cols - 1, hy: row}
	}
}

// wordCell is whether the cell belongs to a word as a shell has them: a path, a flag, a link.
func (g *grid) wordCell(x, y int) bool {
	c := g.cellAbs(x, y)
	if c == nil {
		return false
	}
	if c.Width == 0 {
		return true // a wide character's right half
	}
	for _, r := range c.Content {
		return !unicode.IsSpace(r) && !strings.ContainsRune("\"'`()[]{}<>|,;", r)
	}
	return false
}

// selectTo moves the selection's head to a point of the view.
func (g *grid) selectTo(x, y float32) {
	g.cells.RLock()
	defer g.cells.RUnlock()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sel.hx, g.sel.hy = g.cellUnder(x, y)
	g.sel.on = g.sel.on || g.sel.hx != g.sel.ax || g.sel.hy != g.sel.ay
}

func (g *grid) unselect() {
	g.mu.Lock()
	g.sel = gridSel{}
	g.mu.Unlock()
}

// Selected is the selected words, "" for none. A line that ran over the screen's edge is one line.
func (g *grid) Selected() string {
	g.cells.RLock()
	defer g.cells.RUnlock()
	g.mu.Lock()
	sel := g.sel
	g.mu.Unlock()
	if !sel.on {
		return ""
	}
	_, y0, _, y1 := sel.ordered()
	return g.textOf(sel, y0, y1)
}

// AllText is the history and the screen, as Copy all takes them.
func (g *grid) AllText() string {
	g.cells.RLock()
	defer g.cells.RUnlock()
	last := g.hist() + g.emu.Emulator.Height() - 1
	cols := g.emu.Emulator.Width()
	return strings.Trim(g.textOf(gridSel{on: true, hx: cols - 1, hy: last}, 0, last), "\n")
}

// textOf is the text of the selection's rows y0 to y1. cells held.
func (g *grid) textOf(sel gridSel, y0, y1 int) string {
	cols := g.emu.Emulator.Width()
	var out strings.Builder
	for y := y0; y <= y1; y++ {
		from, to, ok := sel.row(y, cols)
		if !ok {
			continue
		}
		var line strings.Builder
		for x := from; x < to; x++ {
			switch c := g.cellAbs(x, y); {
			case c == nil || c.Content == "" && c.Width != 0:
				line.WriteByte(' ')
			case c.Width != 0:
				line.WriteString(c.Content)
			}
		}
		words := strings.TrimRight(line.String(), " ")
		out.WriteString(words)
		if y < y1 && !g.ranOver(y, cols) {
			out.WriteByte('\n')
		}
	}
	return out.String()
}

// ranOver is whether a row is full to its last cell: the line went on under it. cells held.
func (g *grid) ranOver(y, cols int) bool {
	c := g.cellAbs(cols-1, y)
	return c != nil && (c.Width == 0 || strings.TrimSpace(c.Content) != "")
}

// copyWords puts words on the clipboard; the view says so.
func (g *grid) copyWords(svc ui.Services, words string) {
	if words == "" {
		return
	}
	svc.WriteClipboard(words)
	if said := g.conn.said; said != nil {
		said("Copied")
	}
}

// menu is the grid's own menu: a right click's, or a finger's that held still.
func (g *grid) menu(svc ui.Services) func(m *ui.Menu) {
	return func(m *ui.Menu) {
		g.mu.Lock()
		held, x, y := g.held, g.touchX, g.touchY
		g.held = false
		g.mu.Unlock()
		if held {
			g.selectAt(x, y, 2)
		}
		words := g.Selected()
		if words != "" && m.Item("Copy").Chosen() {
			g.copyWords(svc, words)
			g.unselect()
		}
		if m.Item("Copy all").Chosen() {
			g.copyWords(svc, g.AllText())
		}
		if m.Item("Paste").Chosen() {
			g.paste(svc)
		}
		m.Separator()
		if m.Item("Clear").Chosen() {
			g.type_("\x0c")
		}
	}
}
