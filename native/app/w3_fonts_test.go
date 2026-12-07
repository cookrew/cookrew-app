//go:build !windows

package app

import "testing"

// Off Windows the stacks are the renderer's, exactly (fonts_stacks.go): W3's
// Windows fallbacks change nothing here.
func TestW3FontStacksOffWindows(t *testing.T) {
	for got, want := range map[string]string{
		Serif:       "Iowan Old Style, Palatino Linotype, Palatino, Songti SC, STSong, Georgia, serif",
		Mono:        "JetBrains Mono, SF Mono, Menlo, monospace",
		Sans:        "Inter, system-ui, sans-serif",
		faceSerif:   "Georgia, 'Songti SC', 'STSong', 'Noto Serif SC', serif",
		faceSongti:  "'Songti SC', 'STSong', 'Noto Serif SC', 'Iowan Old Style', Georgia, serif",
		faceMono:    "'JetBrains Mono', 'SF Mono', Menlo, 'PingFang SC', monospace",
		faceDin:     "'DIN Alternate', 'DIN Condensed', Bahnschrift, 'OPPO Sans 4.0', 'PingFang SC', sans-serif",
		faceFutura:  "Futura, 'Century Gothic', 'Avenir Next', 'PingFang SC', sans-serif",
		faceRounded: "'Arial Rounded MT Bold', 'SF Pro Rounded', Nunito, 'PingFang SC', sans-serif",
		p7UIMono:    "SF Mono, Menlo, monospace",
	} {
		if got != want {
			t.Errorf("stack %q, want %q", got, want)
		}
	}
}
