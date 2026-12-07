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

// The skins' display and body faces (skin-look.ts).
const (
	faceSerif   = "Georgia, Literata, 'Songti SC', 'STSong', 'Noto Serif SC', serif"
	faceSongti  = "'Songti SC', 'STSong', 'Noto Serif SC', 'Iowan Old Style', Georgia, Literata, serif"
	faceMono    = "'JetBrains Mono', 'SF Mono', Menlo, 'PingFang SC', monospace"
	faceDin     = "'DIN Alternate', 'DIN Condensed', Bahnschrift, 'OPPO Sans 4.0', Inter, 'PingFang SC', sans-serif"
	faceFutura  = "Futura, 'Century Gothic', 'Avenir Next', Inter, 'PingFang SC', sans-serif"
	faceRounded = "'Arial Rounded MT Bold', 'SF Pro Rounded', Nunito, Inter, 'PingFang SC', sans-serif"
)

// p7UIMono is the page's ui-monospace (.zv-gf-ws, .zv-gf-mc): SF Mono on a Mac.
const p7UIMono = "SF Mono, Menlo, monospace"
