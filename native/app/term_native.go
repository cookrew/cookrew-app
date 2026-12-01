//go:build !js

package app

import (
	"github.com/egoist/mygo/plugins/terminal"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// On the desktop the screen is MyGo's terminal (libghostty-vt), the pane its Conn.
type ghostty struct {
	t    *terminal.Terminal
	font float32
}

func newScreen(conn *termConn, theme *terminal.Theme, _ func()) (screen, error) {
	font, pad := float32(13), terminal.Padding{X: 10, Y: 8}
	// The Setup line's screen is SetupScreen.tsx's: 12px type, .cr-routing-screen's padding.
	if conn.skin == m17SetupScreen {
		font, pad = m17SetupBase, terminal.Padding{X: m17SetupPadX, Y: m17SetupPadY}
	}
	t, err := terminal.New(terminal.Options{
		Conn:            conn,
		ResizeByConn:    true,
		Font:            terminal.Font{Family: Mono, Size: font},
		Theme:           theme,
		MinimumContrast: 4.5,
		Padding:         pad,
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
			if paste := m17BuildAttachmentPaste(paths); paste != "" {
				conn.input(paste)
			}
			return true
		},
	})
	if err != nil {
		return nil, err
	}
	return &ghostty{t: t, font: font}, nil
}

// SetFont is the size this pane draws at (a setup screen's fitted one).
func (g *ghostty) SetFont(size float32) {
	if size == g.font {
		return
	}
	g.font = size
	g.t.SetFont(terminal.Font{Family: Mono, Size: size})
}

func (g *ghostty) View(c *ui.Context, label string) ui.Element {
	return terminal.View(c, g.t).Fill().Label(label)
}
func (g *ghostty) Resize(cols, rows int) { g.t.Resize(cols, rows) }
func (g *ghostty) Size() (int, int)      { return g.t.Size() }
func (g *ghostty) Text() string          { return g.t.Text() }
func (g *ghostty) Close()                { g.t.Close() }
