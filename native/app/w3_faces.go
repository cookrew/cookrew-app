package app

import "strings"

// w3Fallbacks are Windows' own faces for what a renderer's list may not name:
// Chinese, whatever the user's locale (the system's fallback picks Han glyphs
// by language: Yu Gothic on a Japanese Windows), and colour emoji.
var w3Fallbacks = []string{"Microsoft YaHei UI", "Segoe UI Emoji"}

// w3WindowsFace is a CSS family list with Windows' fallbacks after it, the
// ones it does not name already (W3, native/WINDOWS-W3.md). After, not
// before, its generic family: MyGo's DirectWrite text draws with the list's
// first family Windows has, and a generic family stands for Windows' own
// (sans-serif for Segoe UI, serif for Times New Roman, monospace for Cascadia
// Mono or Consolas: internal/text/dwrite_windows.go · dwGeneric), so a list
// whose named faces Windows lacks (Futura, Arial Rounded MT Bold) still draws
// its Latin in the generic's face, not in YaHei's. Its fallbacks take every
// family after the face, in order, generic ones left out, before the
// system's: so the Chinese and emoji a face lacks are YaHei's and Segoe UI
// Emoji's. Untagged, so that a Mac tests it.
func w3WindowsFace(css string) string {
	if strings.TrimSpace(css) == "" {
		return css
	}
	named := map[string]bool{}
	for _, f := range strings.Split(css, ",") {
		named[strings.ToLower(strings.Trim(strings.TrimSpace(f), `'"`))] = true
	}
	quoted := strings.ContainsAny(css, `'"`)
	out := css
	for _, f := range w3Fallbacks {
		if named[strings.ToLower(f)] {
			continue
		}
		if quoted {
			f = "'" + f + "'"
		}
		out += ", " + f
	}
	return out
}
