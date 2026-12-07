package app

// The skins' display and body faces, exactly as skin-look.ts writes them, on every platform:
// they are the skins' data, which the catalog carries and the renderer's oracle compares
// (TestSkinLookOracle) and the themes' tests hold k.Face to. On Windows what a face lacks
// (Chinese, emoji) takes the system's own fallback (native/FEATURE-GAPS.md W-P4).
const (
	faceSerif   = "Georgia, Literata, 'Songti SC', 'STSong', 'Noto Serif SC', serif"
	faceSongti  = "'Songti SC', 'STSong', 'Noto Serif SC', 'Iowan Old Style', Georgia, Literata, serif"
	faceMono    = "'JetBrains Mono', 'SF Mono', Menlo, 'PingFang SC', monospace"
	faceDin     = "'DIN Alternate', 'DIN Condensed', Bahnschrift, 'OPPO Sans 4.0', Inter, 'PingFang SC', sans-serif"
	faceFutura  = "Futura, 'Century Gothic', 'Avenir Next', Inter, 'PingFang SC', sans-serif"
	faceRounded = "'Arial Rounded MT Bold', 'SF Pro Rounded', Nunito, Inter, 'PingFang SC', sans-serif"
)
