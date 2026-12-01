package app

import (
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
)

// TestP2RelayGaugeLine is zoom/RelayGaugeLine.tsx under Studio's name on the
// console's devices level, against parity/ref/p8-gauges.png (its reading:
// console-scenes.json · gauges — swap past a quarter of memory, 4% of the disk
// free, no GPU) and p8-gaugeswait.png (asked, not answered: four waiting cells).
// The reading is handed over as the relay's answer would be (followGauges).
func TestP2RelayGaugeLine(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "console-scenes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Gauges json.RawMessage `json:"gauges"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	d := p8Load(t)
	p := p8Console(t, d, "open")
	line := map[string]image.Rectangle{"line": image.Rect(30, 455, 400, 500)}

	set := func(g *Gauges, asked bool) {
		p.app.mu.Lock()
		if asked {
			p.app.gauges[d.Studio] = g
		} else {
			delete(p.app.gauges, d.Studio)
		}
		p.app.mu.Unlock()
		p.app.sync()
	}
	g := p2ParseGauges(fx.Gauges)
	if g == nil {
		t.Fatal("the fixture's reading did not parse")
	}
	set(g, true)
	p8Shot(t, "gauges", p.app.View, line)
	set(nil, false)
	p8Shot(t, "gaugeswait", p.app.View, line)
}
