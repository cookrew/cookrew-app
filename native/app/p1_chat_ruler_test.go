package app

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// A ruler, not a budget: Reviewer's chat at 900 tall, nothing scrolled, written
// beside the renderer's (parity/ref/p1-chattall.png) to compare the turns' rows.
func TestP1ChatRuler(t *testing.T) {
	if os.Getenv("P1_RULER") == "" {
		t.Skip("P1_RULER=1 writes the ruler")
	}
	s, settle := p2Store(t)
	s.src = p1IndexSource{s.src.(p2DeskSource)}
	s.openFull("rr-reviewer")
	view := ui.NewTester(s.View, 1180, 900)
	for i := 0; i < 5; i++ {
		view.Frame()
		time.Sleep(30 * time.Millisecond)
		settle()
	}
	writePNG(t, filepath.Join("..", "parity", "out", "p1-chattall.png"), view.Image())
}
