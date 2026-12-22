package app

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

// Owner 12-22: in the dark, words were written in nearly the color of what is under them.
// The default look filled and wrote with black in both schemes, and its night paper is black.

func defaultLook(t *testing.T, night bool) Ink {
	t.Helper()
	sorbetOn(t)
	k := mobileInk(InkOf("ink", night), 390)
	if k.sorbet == nil || k.Dark != night {
		t.Fatalf("the default look is off (night=%v)", night)
	}
	return k
}

func TestTheDefaultLooksWordsReadInBothSchemes(t *testing.T) {
	for _, night := range []bool{false, true} {
		k := defaultLook(t, night)
		pastel := k.onPastel()
		for _, p := range []struct {
			name    string
			fg, bg  ui.Color
			atLeast float64
		}{
			{"accent on the paper", k.Gold, k.Paper, 4.5},
			{"accent on the card", k.Gold, k.Card, 4.5},
			{"on an accent fill", k.OnGold, k.Gold, 4.5},
			{"on a seal", k.OnSeal, k.SealFill, 4.5},
			{"on a wait badge", k.OnWait, k.WaitFill, 4.5},
			{"on a badge", k.OnBadge, k.BadgeFill, 4.5},
			{"on a violet chip", k.Ink, k.VioletSoft, 4.5},
			{"code in a reply", glowOf(k), k.Paper2, 4.5},
			{"a link in a reply", glowOf(k), k.Card, 4.5},
			{"words on a prompt", pastel.Ink, k.sorbet.lilacA, 4.5},
			{"fold on a prompt", pastel.SealText, k.sorbet.lilacA, 4.5},
			{"fold on a waiting word", pastel.SealText, k.sorbet.butterA, 4.5},
			{"note on a waiting word", pastel.Muted.Over(k.sorbet.butterA), k.sorbet.butterA, 4},
			{"a refusal", k.legible(p1Danger), k.Card, 4.5},
			{"an error", k.legible(routeRose), k.Card, 4.5},
			{"a done", k.legible(routeOK), k.Card, 4.5},
			{"words on a refusal's band", k.Ink, k.tinted(ui.Hex("#f1e4e4"), routeRose), 4.5},
		} {
			if r := contrastOf(p.fg, p.bg); r < p.atLeast {
				t.Errorf("night=%v %s: %.1f:1 (%v on %v), want %.1f", night, p.name, r, p.fg, p.bg, p.atLeast)
			}
		}
	}
}

// What is drawn, not only the tokens: a reply's code, and each kind of primary button.
func TestCodeAndPrimaryButtonsReadInBothSchemes(t *testing.T) {
	for _, night := range []bool{false, true} {
		k := defaultLook(t, night)
		for name, draw := range map[string]func(c *ui.Context){
			"code": func(c *ui.Context) {
				Markdown(c, k, "`npm run build`", 200)
			},
			"board":  func(c *ui.Context) { p7Button(c, k, "Select all", true, false, func() {}) },
			"gate":   func(c *ui.Context) { gkBtn(c, k, "Select all", true, false, func() {}) },
			"chip":   func(c *ui.Context) { gkChip(c, k, "Select all", true, func() {}) },
			"sheet":  func(c *ui.Context) { p1Btn(c, k, "Select all", "primary", false, func() {}) },
			"reauth": func(c *ui.Context) { p1SmBtn(c, k, "Select all", true, false, func() {}) },
			"notice": func(c *ui.Context) { noticeButton(c, k, "Select all", true, false, func() {}) },
			"fork":   func(c *ui.Context) { p3ForkButton(c, k, "Select all", "", true, false, func() {}) },
		} {
			img := ui.Render(func(c *ui.Context) {
				ui.Row(c).Size(200, 36).AlignItems(ui.Start).Background(k.Card).Children(func() { draw(c) })
			}, 200, 36, 2)
			// Inside the words: past a button's own edge.
			if got := inkSpread(img, image.Rect(20, 8, 90, 32)); got < 90 {
				t.Errorf("night=%v %s: the words do not stand out (spread %d)", night, name, got)
			}
		}
	}
}

// An item's initial on its tint, for every tint a thing can take, on every skin drawn dark.
func TestAnItemsInitialReadsOnItsTintInTheDark(t *testing.T) {
	looks := map[string]Ink{"default": defaultLook(t, true)}
	for id := range skins {
		if k := InkOf(id, true); k.Dark {
			looks[id] = k
		}
	}
	for name, k := range looks {
		seen := map[ui.Color]bool{}
		for i := 0; len(seen) < len(tints) && i < 1000; i++ {
			id := itoa(i)
			if seen[tintOf(id)] {
				continue
			}
			seen[tintOf(id)] = true
			if r := contrastOf(k.onTint(id), k.tintFill(id)); r < 4.5 {
				t.Errorf("%s: %.1f:1 (%v on %v)", name, r, k.onTint(id), k.tintFill(id))
			}
		}
	}
}

func TestAnAgentsNameReadsOnItsColorInTheDark(t *testing.T) {
	k := defaultLook(t, true)
	for hue := 0; hue < 360; hue++ {
		if r := contrastOf(k.onHue(cursorInk(hue)), cursorInk(hue)); r < 4.5 {
			t.Errorf("hue %d: %.1f:1", hue, r)
		}
	}
}
