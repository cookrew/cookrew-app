package app

import "github.com/egoist/mygo/ui"

// THE PAGE'S SCHEME (main.tsx · applyColorScheme(browserPage); color-scheme.ts ·
// isNight). The desktop's window is always "light": night.css only answers the
// system's dark appearance under data-scheme="auto", which only a browser's page
// (a phone's, the console's) wears. A skin drawn only dark is night anywhere; one
// drawn both ways is night only on an auto page whose system is dark.

// skinNight is color-scheme.ts · isNight for the skin id on a page of that scheme.
func skinNight(id string, auto, systemDark bool) bool {
	sk, ok := skins[id]
	if !ok {
		sk = skins["ink"]
	}
	switch sk.Mode {
	case "dark":
		return true
	case "both":
		return auto && systemDark
	}
	return false
}

// night is the store's page: its skin, at its scheme (SchemeAuto), under the system's appearance.
func (s *Store) night(c *ui.Context) bool {
	return skinNight(s.pageSkin(), s.SchemeAuto, c.Theme().Dark)
}
