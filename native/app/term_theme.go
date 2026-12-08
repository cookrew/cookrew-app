package app

import "github.com/egoist/mygo/ui"

/**
 * A TERMINAL'S COLOURS, the app's own type (owner 12-08, 原生全平台): the terminal
 * plugin is ghostty's, and ghostty's library has no phone build, so only the
 * desktop screen may import it. The colours are plain values, so the grid —
 * the terminal a phone and a browser draw — needs none of the plugin.
 */
type termTheme struct {
	Foreground, Background             ui.Color
	Cursor, CursorText                 ui.Color
	Selection, SelectionText           ui.Color
	Search, SearchText, SearchSelected ui.Color
	SearchSelectedText                 ui.Color
	Palette                            [16]ui.Color
}

// TermThemeT is a terminal's colours.
type TermThemeT = termTheme
