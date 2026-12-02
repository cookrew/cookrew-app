//go:build js

package app

import "github.com/egoist/mygo/plugins/terminal"

// In a browser MyGo's terminal does not run (libghostty-vt is a native
// library): the screen is the cell grid of term_grid.go.
func newScreen(conn *termConn, theme *terminal.Theme, wake func()) (screen, error) {
	return newGrid(conn, theme, wake), nil
}
