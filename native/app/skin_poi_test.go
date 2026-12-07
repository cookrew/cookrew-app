package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestPOIMachine(t *testing.T) {
	if !isSkinID("poi") || skinOf("poi").Mode != "both" {
		t.Fatal("POI must be selectable in both schemes")
	}
	if day, night := skinSwatchOf("poi", false), skinSwatchOf("poi", true); day.Paper != "#d8cfb9" || night.Paper != "#171611" {
		t.Fatalf("POI does not switch from the classic window to the dark monitor: %s / %s", day.Paper, night.Paper)
	}
	if ink := InkOf("poi", false); ink.VI == nil || !ink.squareChrome() || ink.R(12) != 0 || ink.darkStrip() || ink.Face != poiFace {
		t.Fatalf("POI does not carry its whole-app VI into Ink: %+v", ink.VI)
	}
	if glass := InkOf("glass", true); glass.VI == nil || glass.VI.Chrome.Terminal != "glass" || glass.VI.Surfaces["card"].Blur != 24 {
		t.Fatalf("Glass VI was not generated into tokens.json: %+v", glass.VI)
	}
	paint := "\x1b[38;2;0;0;0;48;2;255;255;255m "
	for _, night := range []bool{false, true} {
		if got := paperCursor(paint, "poi", night); got != paint {
			t.Errorf("POI terminal (night=%v) should preserve the white cursor: %q", night, got)
		}
		th := TermTheme("poi", night)
		if th.Background != ui.Hex("#16264a") || th.Cursor != ui.Hex("#e6bb3b") || th.SelectionText != ui.Hex("#f1e8d2") {
			t.Errorf("POI terminal (night=%v) must keep its navy ground, the one gold cursor and a readable selection: %+v", night, th)
		}
	}
}
