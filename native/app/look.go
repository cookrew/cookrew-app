package app

import (
	"bytes"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/egoist/mygo/ui"
)

// The look is generated from the current renderer, never copied by hand:
//
//	node parity/oracle/skins.mjs --write     tokens.json (skin-look.ts, ink-theme.css)
//	node parity/oracle/avatars.mjs           avatars.json (InkAvatar.tsx, CSS resolved)

//go:embed tokens.json
var tokenData []byte

//go:embed avatars.json
var avatarData []byte

//go:embed fonts/inter.ttf
var interFont []byte

//go:embed fonts/jetbrains-mono.ttf
var monoFont []byte

var fontsOnce sync.Once

// RegisterFonts adds the faces the renderer bundles (src/renderer/src/fonts).
func RegisterFonts() {
	fontsOnce.Do(func() {
		ui.RegisterFont(roundedFont, "Nunito")
		ui.RegisterFont(roundedHeavy, "Nunito Extra")
		ui.RegisterFont(interFont, "Inter")
		ui.RegisterFont(monoFont, "JetBrains Mono")
	})
}

// Ink is one skin's tokens in one scheme: the renderer's --sumi-* (and the
// --zv-* the zoom view maps onto them).
type Ink struct {
	sorbet                                *sorbetPalette
	Paper, Paper2, Paper3, Card           ui.Color
	Ink, InkSoft, Muted, Dim              ui.Color
	Hair, Hair2, Rule                     ui.Color
	Seal, SealFill, SealText, OnSeal      ui.Color
	Gold, GoldSoft, OnGold                ui.Color
	Wait, Watch, Moss, Violet, VioletSoft ui.Color
	// WaitFill and OnWait are a waiting count's badge and its number (skin_poi.go · quietFills).
	WaitFill, OnWait ui.Color
	// BadgeFill and OnBadge are a small mark pinned on a face or a coin (a workspace's letter).
	BadgeFill, OnBadge                 ui.Color
	Note, NoteText, Wash, Grain, Scrim ui.Color
	Shadow, ShadowSm                   ui.Color
	Dark                               bool
	// Clear: the window has a material behind it (c.Vibrancy()) and the theme is glass, so
	// the root lets it through and its glass surfaces are tinted, not opaque (skin_glass.go).
	Clear bool
	// Solid: the system asks for reduced transparency, so glass surfaces are opaque cards.
	Solid bool
	Skin  string
	Face  string
	VI    *skinVI
}

type skinFile map[string]struct {
	Mode  string  `json:"mode"`
	VI    *skinVI `json:"vi"`
	Light struct {
		Tokens map[string]string `json:"tokens"`
	} `json:"light"`
	Dark struct {
		Tokens map[string]string `json:"tokens"`
	} `json:"dark"`
}

var skins = func() skinFile {
	var f skinFile
	if err := json.Unmarshal(tokenData, &f); err != nil {
		panic(err)
	}
	return f
}()

// InkOf is a skin's tokens for the scheme the device shows (a skin that has
// only one scheme keeps it).
func InkOf(id string, dark bool) Ink {
	s, ok := skins[id]
	if !ok {
		s = skins["ink"]
	}
	t := s.Light.Tokens
	if dark {
		t = s.Dark.Tokens
	}
	c := func(k string) ui.Color { return ParseColor(t[k]) }
	k := Ink{
		Paper: c("paper"), Paper2: c("paper-2"), Paper3: c("paper-3"), Card: c("card"),
		Ink: c("ink"), InkSoft: c("ink-soft"), Muted: c("muted"), Dim: c("dim"),
		Hair: c("hair"), Hair2: c("hair-2"), Rule: c("rule"),
		Seal: c("seal"), SealFill: c("seal-fill"), SealText: c("seal-text"), OnSeal: c("on-seal"),
		Gold: c("gold"), GoldSoft: c("gold-soft"), OnGold: c("on-gold"),
		Wait: c("wait"), Watch: c("watch"), Moss: c("moss"), Violet: c("violet"), VioletSoft: c("violet-soft"),
		Note: c("note"), NoteText: c("note-text"), Wash: c("wash"), Grain: c("grain"), Scrim: c("scrim"),
		Shadow: c("shadow"), ShadowSm: c("shadow-sm"),
		Dark: dark && s.Mode != "light" || s.Mode == "dark",
		Skin: id, Face: skinFaceOf(id), VI: s.VI,
	}
	k.WaitFill, k.OnWait = k.Wait, k.Card
	k.BadgeFill, k.OnBadge = k.Ink, k.Paper
	return k.quietFills()
}

// ParseColor reads the CSS colours the tokens use: #rgb, #rrggbb, rgb() and rgba().
func ParseColor(s string) ui.Color {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "#") {
		return ui.Hex(s)
	}
	open, end := strings.IndexByte(s, '('), strings.LastIndexByte(s, ')')
	if open < 0 || end < open {
		return ui.Hex("#000")
	}
	parts := strings.Split(s[open+1:end], ",")
	n := func(i int) float64 {
		if i >= len(parts) {
			return 1
		}
		v, _ := strconv.ParseFloat(strings.TrimSpace(parts[i]), 64)
		return v
	}
	return ui.RGBA(uint8(n(0)), uint8(n(1)), uint8(n(2)), float32(n(3)))
}

// ── agents' faces ────────────────────────────────────────────────────────

type avatarFile struct {
	SVG     map[string]string `json:"svg"`
	Overlay map[string]struct {
		Href string  `json:"href"`
		X    float32 `json:"x"`
		Y    float32 `json:"y"`
		W    float32 `json:"w"`
		H    float32 `json:"h"`
	} `json:"overlay"`
}

// Face is an agent's avatar at rest: the disc and its status brush as an SVG,
// and, for a harness whose logo is a bitmap, that bitmap and where it lies
// (fractions of the face's box).
type Face struct {
	SVG  *ui.SVG
	Logo ui.ImageSource
	At   [4]float32
	// Markup is the drawing as flattened (avatars.json), for the parts that
	// move to be cut out of it (m15_face.go); cuts are those parts, parsed.
	Markup string
	// Toned is a face drawn in the worn theme's duotone: its coloured harness logo is not laid over it.
	Toned bool
	cuts  map[string]*ui.SVG
	// layers are its cuts for each phase (m15LayersOf).
	layers map[string]*m15FaceLayers
}

var (
	avatarsOnce sync.Once
	avatars     avatarFile
	faceCache   = map[string]*Face{}
	logoCache   = map[string]ui.ImageSource{}
	faceMu      sync.Mutex
)

// presetPatterns are harness-catalog.ts's presetPattern, in HARNESS_IDS order.
var presetPatterns = []struct {
	id string
	re *regexp.Regexp
}{
	{"claude", regexp.MustCompile(`(?i)claude`)},
	{"codex", regexp.MustCompile(`(?i)codex`)},
	{"opencode", regexp.MustCompile(`(?i)opencode`)},
	{"pi", regexp.MustCompile(`(?i)^pi$|^pi |pi agent|^pi-agent$`)},
	{"agy", regexp.MustCompile(`(?i)antigravity|^agy\b`)},
	{"devin", regexp.MustCompile(`(?i)devin`)},
	{"dsh", regexp.MustCompile(`(?i)deepseek|^dsh\b`)},
	{"alma", regexp.MustCompile(`(?i)^alma\b`)},
}

// HarnessOf is the mark a preset draws (ink-marks.ts · harnessMark): its
// harness when the preset names one, else the shell prompt.
func HarnessOf(preset string) string {
	for _, p := range presetPatterns {
		if p.re.MatchString(preset) {
			return p.id
		}
	}
	return "shell"
}

func loadAvatars() {
	if err := json.Unmarshal(avatarData, &avatars); err != nil {
		panic(err)
	}
}

// splitKey reads an avatars.json key: harness/status/role.
func splitKey(key string) (harness, status string) {
	parts := strings.Split(key, "/")
	return parts[0], parts[1]
}

// FaceOf is agent id's avatar: its harness in a status (idle, working,
// waiting, done, failed, offline), orch with the orchestrator's groove,
// inked with the agent's own seed at the weight its size takes
// (InkAvatar.tsx · WEIGHT: large on the crew and the card, small on a tile).
func FaceOf(id, harness, status string, orch bool, weight string) *Face {
	if look := faceLook.Load(); look != nil && look.sorbet != nil && id != "" && id != "cookrew" && !strings.HasPrefix(id, "new:") {
		return sorbetFaceOf(id, status, orch)
	}
	_, square := squareFaces()
	return FaceOfToned(id, harness, status, orch, weight, square)
}

// FaceOfToned is FaceOf in the worn theme's hand: a square theme (POI) hides the round disc so the
// face stands on its square card (skin_poi.go · faceCard). The mark is the vendor's own, in its
// colours, at rest: no ring, no corner brush. The state is the card's LED, which moves.
func FaceOfToned(id, harness, status string, orch bool, weight string, toned bool) *Face {
	avatarsOnce.Do(loadAvatars)
	role := "crew"
	if orch {
		role = "orch"
	}
	if _, ok := avatars.SVG[harness+"/"+status+"/"+role]; !ok {
		harness = "shell"
	}
	if _, ok := avatars.SVG[harness+"/"+status+"/"+role]; !ok || toned {
		// A POI face is the vendor's mark alone; its state is the card's LED (skin_poi.go · faceCard).
		status = "idle"
	}
	seed := seedOf(id)
	key := fmt.Sprintf("%s/%s/%s/%v/%s/%v", harness, status, role, seed, weight, toned)
	faceMu.Lock()
	defer faceMu.Unlock()
	if f, ok := faceCache[key]; ok {
		return f
	}
	src := reink(avatars.SVG[harness+"/"+status+"/"+role], harness, status, seedOf("parity-"+harness), seed, weight)
	if toned {
		src = poiHideDisc(src)
	}
	f := &Face{SVG: ui.MustParseSVG([]byte(src)), Markup: src, Toned: toned}
	if o, ok := avatars.Overlay[harness]; ok {
		if logo, ok := logoCache[harness]; ok {
			f.Logo = logo
		} else if comma := strings.IndexByte(o.Href, ','); comma > 0 {
			if raw, err := base64.StdEncoding.DecodeString(o.Href[comma+1:]); err == nil {
				if img, err := ui.DecodeImage(bytes.Clone(raw)); err == nil {
					logoCache[harness], f.Logo = img, img
				}
			}
		}
		f.At = [4]float32{o.X, o.Y, o.W, o.H}
	}
	faceCache[key] = f
	return f
}

// weightFor is the weight a face of this size is inked at.
func weightFor(size float32) string {
	if size >= 50 {
		return "large"
	}
	return "small"
}

// Avatar draws a face size DIPs across.
func Avatar(c *ui.Context, f *Face, size float32) ui.Element {
	return faceCard(c, size, "", 0, func() { avatarArt(c, f, size) })
}

// avatarArt is a face's drawing alone, with no cell round it (Avatar and avatarLive frame it).
func avatarArt(c *ui.Context, f *Face, size float32) {
	ui.Image(c, f.SVG).Size(size, size)
	if f.Logo != nil {
		ui.Image(c, f.Logo).Absolute().Left(f.At[0]*size).Top(f.At[1]*size).Size(f.At[2]*size, f.At[3]*size)
	}
}
