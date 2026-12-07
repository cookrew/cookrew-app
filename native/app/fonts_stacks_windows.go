//go:build windows

package app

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

// The skins' display and body faces (skin-look.ts).
const (
	faceSerif   = "Georgia, Literata, 'Songti SC', 'STSong', 'Noto Serif SC', 'Microsoft YaHei UI', 'Segoe UI Emoji', serif"
	faceSongti  = "'Songti SC', 'STSong', 'Noto Serif SC', 'Iowan Old Style', Georgia, Literata, 'Microsoft YaHei UI', 'Segoe UI Emoji', serif"
	faceMono    = "'JetBrains Mono', 'SF Mono', Menlo, 'PingFang SC', 'Cascadia Mono', Consolas, 'Microsoft YaHei UI', 'Segoe UI Emoji', monospace"
	faceDin     = "'DIN Alternate', 'DIN Condensed', Bahnschrift, 'OPPO Sans 4.0', Inter, 'PingFang SC', 'Microsoft YaHei UI', 'Segoe UI Emoji', sans-serif"
	faceFutura  = "Futura, 'Century Gothic', 'Avenir Next', Inter, 'PingFang SC', 'Microsoft YaHei UI', 'Segoe UI Emoji', sans-serif"
	faceRounded = "'Arial Rounded MT Bold', 'SF Pro Rounded', Nunito, Inter, 'PingFang SC', 'Microsoft YaHei UI', 'Segoe UI Emoji', sans-serif"
)

// p7UIMono is the page's ui-monospace (.zv-gf-ws, .zv-gf-mc): Consolas, as
// Chrome draws ui-monospace on Windows.
const p7UIMono = "Consolas, Cascadia Mono, Microsoft YaHei UI, Segoe UI Emoji, monospace"
