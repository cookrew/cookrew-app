package app

import "testing"

func TestW3WindowsFace(t *testing.T) {
	// A skin's face: its list as skin-look.ts writes it, then Windows' fallbacks.
	for in, want := range map[string]string{
		faceFutura:  faceFutura + ", 'Microsoft YaHei UI', 'Segoe UI Emoji'",
		faceRounded: faceRounded + ", 'Microsoft YaHei UI', 'Segoe UI Emoji'",
		faceMono:    faceMono + ", 'Microsoft YaHei UI', 'Segoe UI Emoji'",
		faceSongti:  faceSongti + ", 'Microsoft YaHei UI', 'Segoe UI Emoji'",
		// skin_tokens.go's own swatches.
		"'Helvetica Neue', Helvetica, Arial, sans-serif": "'Helvetica Neue', Helvetica, Arial, sans-serif, 'Microsoft YaHei UI', 'Segoe UI Emoji'",
		// Unquoted lists get unquoted names; a name the list has is not named twice, in any case or quote.
		"Inter, system-ui, sans-serif":         "Inter, system-ui, sans-serif, Microsoft YaHei UI, Segoe UI Emoji",
		"Georgia, 'microsoft yahei ui', serif": "Georgia, 'microsoft yahei ui', serif, 'Segoe UI Emoji'",
		"Segoe UI Emoji, Microsoft YaHei UI":   "Segoe UI Emoji, Microsoft YaHei UI",
		"Georgia":                              "Georgia, Microsoft YaHei UI, Segoe UI Emoji",
		"":                                     "",
		"  ":                                   "  ",
	} {
		if got := w3WindowsFace(in); got != want {
			t.Errorf("w3WindowsFace(%q)\n got  %q\n want %q", in, got, want)
		}
	}
}
