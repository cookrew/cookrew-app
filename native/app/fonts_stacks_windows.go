//go:build windows

package app

import "sync"

// THE APP'S FONT STACKS ON WINDOWS (W3, native/WINDOWS-W3.md): the renderer's
// faces first, as on a Mac (fonts_stacks.go), then Windows' own as the
// fallbacks that MyGo's DirectWrite text tries in order before the system's:
// Segoe UI (the system's UI face), Microsoft YaHei UI (Chinese, whatever the
// user's locale: the system's own fallback picks Han glyphs by language, Yu
// Gothic on a Japanese one) and Segoe UI Emoji (colour emoji). MyGo leaves
// the generic families (system-ui, sans-serif, …) out of a list's fallbacks
// (internal/text/dwrite_windows.go · fallback), so they are named. The
// monospaced stacks fall back on Windows' monospaced faces before the
// Chinese one, not on Segoe UI.

// The renderer's three faces (zoom.css --zv-serif, --zv-mono; styles.css Inter).
const (
	Serif = "Iowan Old Style, Palatino Linotype, Palatino, Songti SC, STSong, Georgia, Microsoft YaHei UI, Segoe UI Emoji, serif"
	Mono  = "JetBrains Mono, Cascadia Mono, Consolas, Microsoft YaHei UI, Segoe UI Emoji, monospace"
	Sans  = "Inter, Segoe UI, Microsoft YaHei UI, Segoe UI Emoji, sans-serif"
)

// w3DrawnFace is a family list the renderer wrote (a skin's faces, skin_faces.go) as Windows
// draws it: Windows' fallbacks after it (w3WindowsFace), worked out once per list, as every
// frame draws it again. A skin's data stays the renderer's (TestSkinLookOracle). From p5's
// a0fe2b6a (W3, run 47033313277), applied where a skin's face is handed out (skinFaceOf).
func w3DrawnFace(css string) string {
	w3Drawn.RLock()
	got, ok := w3Drawn.lists[css]
	w3Drawn.RUnlock()
	if ok {
		return got
	}
	got = w3WindowsFace(css)
	w3Drawn.Lock()
	w3Drawn.lists[css] = got
	w3Drawn.Unlock()
	return got
}

var w3Drawn = struct {
	sync.RWMutex
	lists map[string]string
}{lists: map[string]string{}}

// p7UIMono is the page's ui-monospace (.zv-gf-ws, .zv-gf-mc): Consolas, as
// Chrome draws ui-monospace on Windows.
const p7UIMono = "Consolas, Cascadia Mono, Microsoft YaHei UI, Segoe UI Emoji, monospace"
