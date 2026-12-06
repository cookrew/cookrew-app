package app

// THE SKINS (shared/skins.ts) and the thirteen drawn ones' looks
// (skins/skin-look.ts · LOOKS): bowel's palettes, each skin's face, its glow
// and its texture. Checked against the renderer: skin_look_oracle_test.go.

// skinInfo is shared/skins.ts · SkinInfo.
type skinInfo struct {
	ID, Name, Zh, Note, Mode, Accent string
}

// skinCatalog is SKINS, in the picker's order.
var skinCatalog = []skinInfo{
	{ID: "ink", Name: "Paper", Zh: "纸墨", Note: "Warm paper and ink, set quietly", Mode: "both", Accent: "#E2B866"},
	{ID: "broadsheet", Name: "Broadsheet", Zh: "报刊", Note: "Newsprint, serif headlines and vermilion", Mode: "both", Accent: "#B3261E"},
	{ID: "phosphor", Name: "Phosphor", Zh: "荧光屏", Note: "An old green terminal: monospace and scan lines", Mode: "dark", Accent: "#46F08A"},
	{ID: "neon", Name: "Neon", Zh: "霓虹", Note: "Glowing magenta and cyan on midnight violet", Mode: "dark", Accent: "#FF3FA4"},
	{ID: "blueprint", Name: "Blueprint", Zh: "蓝图", Note: "Engineer’s blue, a grid and drafting type", Mode: "dark", Accent: "#FFD166"},
	{ID: "sakura", Name: "Sakura", Zh: "樱", Note: "Blossom pink, soft type and falling petals", Mode: "both", Accent: "#E45A8A"},
	{ID: "shanshui", Name: "Shanshui", Zh: "山水", Note: "Rice paper, serif type and a red seal, hills in the mist", Mode: "both", Accent: "#C8372D"},
	{ID: "celadon", Name: "Celadon", Zh: "青瓷", Note: "Pale green glaze, serif headlines and a fine crackle", Mode: "both", Accent: "#3E9C82"},
	{ID: "dunhuang", Name: "Dunhuang", Zh: "敦煌", Note: "A mural’s ochre, azurite, malachite and cinnabar", Mode: "both", Accent: "#1E8573"},
	{ID: "dusk", Name: "Dusk", Zh: "暮色", Note: "An indigo sky sinking to a line of warm light", Mode: "dark", Accent: "#FF9E7A"},
	{ID: "aurora", Name: "Aurora", Zh: "极光", Note: "Curtains of green and violet over a polar night", Mode: "dark", Accent: "#5FF0B0"},
	{ID: "obsidian", Name: "Obsidian", Zh: "黑曜", Note: "True black, hairlines and one ember of orange", Mode: "dark", Accent: "#FF7A1A"},
	{ID: "glass", Name: "Glass", Zh: "玻璃", Note: "A see-through navy terminal over a blurred desk, and one yellow", Mode: "dark", Accent: "#F2D338"},
	{ID: "poi", Name: "POI Machine", Zh: "POI 机器", Note: "Local preview: beige windows, black monitors, and a navy terminal", Mode: "both", Accent: poiAccent},
	{ID: "riso", Name: "Riso", Zh: "孔版", Note: "Risograph: blue ink, fluorescent pink and halftone dots", Mode: "light", Accent: "#FF48A0"},
	{ID: "root", Name: "Root", Zh: "根", Note: "Black, pale ink and one red, as a terminal draws", Mode: "dark", Accent: "#FF3B3B"},
}

// skinOf is skinInfo(id): the skin, or the first (Paper) for anything else.
func skinOf(id string) skinInfo {
	for _, s := range skinCatalog {
		if s.ID == id {
			return s
		}
	}
	return skinCatalog[0]
}

// isSkinID is isSkinId: only an exact id is a skin.
func isSkinID(id string) bool {
	for _, s := range skinCatalog {
		if s.ID == id {
			return true
		}
	}
	return false
}

// skinLook is skin-look.ts · Look.
type skinLook struct {
	Light, Dark         *skinPal
	Display, Body, Glow string
	Glass               *skinGlass
	Texture             func(p skinPal) []skinLayer
}

const (
	faceSerif   = "Georgia, Literata, 'Songti SC', 'STSong', 'Noto Serif SC', serif"
	faceSongti  = "'Songti SC', 'STSong', 'Noto Serif SC', 'Iowan Old Style', Georgia, Literata, serif"
	faceMono    = "'JetBrains Mono', 'SF Mono', Menlo, 'PingFang SC', monospace"
	faceDin     = "'DIN Alternate', 'DIN Condensed', Bahnschrift, 'OPPO Sans 4.0', Inter, 'PingFang SC', sans-serif"
	faceFutura  = "Futura, 'Century Gothic', 'Avenir Next', Inter, 'PingFang SC', sans-serif"
	faceRounded = "'Arial Rounded MT Bold', 'SF Pro Rounded', Nunito, Inter, 'PingFang SC', sans-serif"
)

// skinPick is `p.dark ? a : b`.
func skinPick(dark bool, a, b string) string {
	if dark {
		return a
	}
	return b
}

func skinPickN(dark bool, a, b float64) float64 {
	if dark {
		return a
	}
	return b
}

var skinLooks = map[string]skinLook{
	"poi": poiLook,
	"broadsheet": {
		Light:   &skinPal{Dark: false, Paper: "#efe7d4", Paper2: "#e7dec8", Card: "#f5eedd", Sheet: "#f8f2e4", Ink: "#1b1712", Ink2: "#3e372d", Mute: "#6f6555", Faint: "#bcb098", Signal: "#b3261e", Good: "#2f6b3a", Warn: "#a8700c", Blue: "#1f3f74", AI: "#6b3d7a", Media: "#b3261e", Dev: "#2b6a66"},
		Dark:    &skinPal{Dark: true, Paper: "#1a1814", Paper2: "#201d18", Card: "#24211b", Sheet: "#2a261f", Ink: "#efe6d0", Ink2: "#cdc3ab", Mute: "#9a917b", Faint: "#4e483b", Signal: "#e0533f", Good: "#6fb87a", Warn: "#e2a540", Blue: "#7d9bd1", AI: "#b48ac4", Media: "#e0705f", Dev: "#66b3a9"},
		Display: "Georgia, 'Times New Roman', Literata, 'Songti SC', 'STSong', serif",
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{skinSpecks(p.Ink, skinPickN(p.Dark, 0.05, 0.07), 90, 220), skinVignette("#5a3c14", skinPickN(p.Dark, 0.3, 0.14))}
		},
	},
	"phosphor": {
		Dark:    &skinPal{Dark: true, Paper: "#050b07", Paper2: "#08120b", Card: "#0b170e", Sheet: "#0e1d12", Ink: "#a6ffbc", Ink2: "#74dc8f", Mute: "#4fa566", Faint: "#1e4a2a", Signal: "#ff5f4a", Good: "#5dff8a", Warn: "#ffc24a", Blue: "#46f08a", AI: "#f5c542", Media: "#ff7a59", Dev: "#39d5ff"},
		Display: faceMono, Body: faceMono, Glow: "rgba(70, 240, 138, 0.55)",
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{
				{Image: "repeating-linear-gradient(to bottom, transparent 0 2px, rgba(0, 0, 0, 0.28) 2px 3px)"},
				skinGlowAt("50%", "50%", "70vmax", p.Ink, 0.05),
				skinVignette("#000000", 0.55),
			}
		},
	},
	"neon": {
		Dark:    &skinPal{Dark: true, Paper: "#0d0a1f", Paper2: "#130f2b", Card: "#171233", Sheet: "#1c163f", Ink: "#f6f2ff", Ink2: "#cbc2f2", Mute: "#9890c6", Faint: "#3b3468", Signal: "#ff3b6b", Good: "#2bffc6", Warn: "#ffd23f", Blue: "#3bd8ff", AI: "#b46bff", Media: "#ff3fa4", Dev: "#2bffc6"},
		Display: faceFutura, Glow: "rgba(255, 63, 164, 0.6)",
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{
				{Image: "linear-gradient(90deg, " + p.Media + ", " + p.Blue + ")", Size: "100% 2px", Position: "top left", Repeat: "no-repeat"},
				skinGlowAt("8%", "5%", "60vmax", p.Media, 0.16),
				skinGlowAt("95%", "98%", "60vmax", p.Blue, 0.13),
				skinGlowAt("60%", "40%", "32vmax", p.AI, 0.05),
			}
		},
	},
	"blueprint": {
		Dark:    &skinPal{Dark: true, Paper: "#0e3363", Paper2: "#113a6e", Card: "#123e76", Sheet: "#15457f", Ink: "#f0f7ff", Ink2: "#c7def6", Mute: "#9dbce0", Faint: "#3f6ca3", Signal: "#ff7a59", Good: "#7dffb3", Warn: "#ffd166", Blue: "#ffffff", AI: "#ffd166", Media: "#ff8fa3", Dev: "#7de3ff"},
		Display: faceDin,
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{
				{Image: "linear-gradient(to right, " + skinAlpha(p.Ink, 0.1) + " 1px, transparent 1px)", Size: "80px 80px"},
				{Image: "linear-gradient(to bottom, " + skinAlpha(p.Ink, 0.1) + " 1px, transparent 1px)", Size: "80px 80px"},
				{Image: "linear-gradient(to right, " + skinAlpha(p.Ink, 0.045) + " 1px, transparent 1px)", Size: "16px 16px"},
				{Image: "linear-gradient(to bottom, " + skinAlpha(p.Ink, 0.045) + " 1px, transparent 1px)", Size: "16px 16px"},
				skinVignette("#04142b", 0.35),
			}
		},
	},
}
