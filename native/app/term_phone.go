//go:build android || ios

package app

/**
 * A PHONE'S TERMINAL IS THE GRID (owner 12-08, 原生全平台): the plugin's screen needs
 * ghostty's library, which has no phone build. The grid is pure Go (charmbracelet/x/vt
 * reads the stream, each row is drawn as the app's own text), so a phone shows the
 * agent's terminal without any native terminal library.
 */
func newScreen(conn *termConn, theme *termTheme, wake func()) (screen, error) {
	return newGrid(conn, theme, wake), nil
}
