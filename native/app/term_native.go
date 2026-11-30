//go:build !js

package app

import (
	"github.com/egoist/mygo/plugins/terminal"
	"github.com/egoist/mygo/ui"
)

// On the desktop the screen is MyGo's terminal (libghostty-vt), the pane its Conn.
type ghostty struct{ t *terminal.Terminal }

func newScreen(conn *termConn, theme *terminal.Theme, _ func()) (screen, error) {
	t, err := terminal.New(terminal.Options{
		Conn:            conn,
		ResizeByConn:    true,
		Font:            terminal.Font{Family: Mono, Size: 13},
		Theme:           theme,
		MinimumContrast: 4.5,
		Padding:         terminal.Padding{X: 10, Y: 8},
	})
	if err != nil {
		return nil, err
	}
	return ghostty{t}, nil
}

func (g ghostty) View(c *ui.Context, label string) ui.Element {
	return terminal.View(c, g.t).Fill().Label(label)
}
func (g ghostty) Resize(cols, rows int) { g.t.Resize(cols, rows) }
func (g ghostty) Size() (int, int)      { return g.t.Size() }
func (g ghostty) Text() string          { return g.t.Text() }
func (g ghostty) Close()                { g.t.Close() }
