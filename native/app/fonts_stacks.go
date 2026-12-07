//go:build !windows

package app

// THE APP'S FONT STACKS — family lists as CSS writes them, which MyGo's text
// takes. These are the renderer's, as on a Mac (and in the browser);
// fonts_stacks_windows.go has Windows' (W3: Segoe UI, Microsoft YaHei UI and
// Segoe UI Emoji as the fallbacks, native/WINDOWS-W3.md).

// The renderer's three faces (zoom.css --zv-serif, --zv-mono; styles.css Inter).
const (
	Serif = "Iowan Old Style, Palatino Linotype, Palatino, Songti SC, STSong, Georgia, serif"
	Mono  = "JetBrains Mono, SF Mono, Menlo, monospace"
	Sans  = "Inter, system-ui, sans-serif"
)

// w3DrawnFace is a family list the renderer wrote (a skin's faces, skin_faces.go) as it is
// drawn: off Windows, exactly as written.
func w3DrawnFace(css string) string { return css }

// p7UIMono is the page's ui-monospace (.zv-gf-ws, .zv-gf-mc): SF Mono on a Mac.
const p7UIMono = "SF Mono, Menlo, monospace"
