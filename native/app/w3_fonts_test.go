//go:build !windows

package app

import "testing"

// Off Windows the stacks are the renderer's, exactly (fonts_stacks.go): W3's
// Windows fallbacks change nothing here.
func TestW3FontStacksOffWindows(t *testing.T) {
	// The skins' faces are held to skin-look.ts by TestSkinLookOracle.
	for got, want := range map[string]string{
		Serif:    "Iowan Old Style, Palatino Linotype, Palatino, Songti SC, STSong, Georgia, serif",
		Mono:     "JetBrains Mono, SF Mono, Menlo, monospace",
		Sans:     "Inter, system-ui, sans-serif",
		p7UIMono: "SF Mono, Menlo, monospace",
	} {
		if got != want {
			t.Errorf("stack %q, want %q", got, want)
		}
	}
}
