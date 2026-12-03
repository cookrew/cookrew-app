package app

import (
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// VoiceBar.tsx: the prompt box's tray with an agent in it — 📎, 🔊, the divider and
// its keys (Esc ← ↓ ↑ → paste), and the ^ — against parity/ref/p8-voice*.png
// (ref-p8.mjs: Reviewer in full, as ref-p2.mjs opens it). Drawn on P2's store.
func TestP8ParityVoice(t *testing.T) {
	t.Run("voice", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		p8DrawP2(t, s, settle, "voice", image.Rect(676, 705, 988, 743))
	})
	// Spoken replies on: its button gold (use-spoken-replies.ts).
	t.Run("voice-on", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.pr.voice.on = true
		p8DrawP2(t, s, settle, "voice-on", image.Rect(676, 705, 988, 743))
	})
}

// p8DrawP2 is p2Draw against parity/ref/p8-<name>.png, at the shared budget (4.5 / 6%).
func p8DrawP2(t *testing.T, s *Store, settle func(), name string, crop image.Rectangle) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	time.Sleep(50 * testSlow * time.Millisecond)
	settle()
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, "p8-"+name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p8-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p8.mjs %s", name, err, name)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, diff := compare(got.SubImage(crop), ref.(sub).SubImage(crop))
	writePNG(t, filepath.Join(out, "p8-"+name+"-diff.png"), diff)
	t.Logf("%-9s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, m, o*100)
	if m > 4.5 || o > 0.06 {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget 4.50), off %.1f%% (budget 6.0%%); see parity/out/p8-%s-diff.png", name, m, o*100, name)
	}
}
