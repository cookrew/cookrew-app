package app

import (
	"bufio"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"testing"
)

// p2-gauges.mjs (shared/machine-gauges.ts) against p2_gauges.go: what a
// machine's answer reads as, and the four cells drawn from it, on random answers.
func TestP2GaugesOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("no node")
	}
	cmd := exec.Command("node", "../parity/oracle/p2-gauges.mjs")
	cmd.Stderr = os.Stderr
	in, _ := cmd.StdinPipe()
	outPipe, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { in.Close(); cmd.Wait() }()
	out := bufio.NewReader(outPipe)
	r := rand.New(rand.NewSource(23))
	odd := []any{nil, "12", true, -1.0, []any{}, map[string]any{}, 101.0}
	num := func(scale float64) any {
		switch r.Intn(10) {
		case 0:
			return odd[r.Intn(len(odd))]
		case 1:
			return 0.0
		case 2:
			return math.Round(r.Float64()*scale*10) / 10
		case 3:
			return float64(r.Intn(8)) * scale / 8 // shares at the thresholds
		}
		return r.Float64() * scale
	}
	bytes := func() any { return num([]float64{64 << 30, 2e12, 5e9}[r.Intn(3)]) }
	answer := func() any {
		if r.Intn(15) == 0 {
			return odd[r.Intn(len(odd))]
		}
		g := map[string]any{"at": num(2e12), "cpuPercent": num(110), "gpuPercent": num(110), "gpuAbsent": r.Intn(3) == 0}
		if r.Intn(6) > 0 {
			total := bytes()
			used := bytes()
			if t, ok := total.(float64); ok && r.Intn(2) == 0 {
				used = t * []float64{0.5, 0.9, 0.97, 0.995, r.Float64()}[r.Intn(5)]
			}
			g["memory"] = map[string]any{"usedBytes": used, "totalBytes": total, "swapUsedBytes": bytes(), "kernelLevel": num(5)}
		}
		if r.Intn(6) > 0 {
			total := bytes()
			free := bytes()
			if t, ok := total.(float64); ok && r.Intn(2) == 0 {
				free = t * []float64{0.04, 0.05, 0.08, 0.1, r.Float64()}[r.Intn(5)]
			}
			g["disk"] = map[string]any{"freeBytes": free, "totalBytes": total}
		}
		return g
	}
	type cell struct {
		Key   string   `json:"key"`
		Label string   `json:"label"`
		Value string   `json:"value"`
		Sub   *string  `json:"sub"`
		Share *float64 `json:"share"`
		Tone  string   `json:"tone"`
	}
	const cases = 4000
	bad, read, tones := 0, 0, map[string]int{}
	for i := 0; i < cases && bad < 10; i++ {
		raw, _ := json.Marshal(answer())
		in.Write(append(raw, '\n'))
		line, err := out.ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var want struct{ Cells []cell }
		if err := json.Unmarshal(line, &want); err != nil {
			t.Fatal(err)
		}
		g := p2ParseGauges(raw)
		if (g == nil) != (want.Cells == nil) {
			t.Errorf("%s: read %v, renderer %v", raw, g != nil, want.Cells != nil)
			bad++
			continue
		}
		if g == nil {
			continue
		}
		read++
		got := p2GaugeCells(g)
		for j, w := range want.Cells {
			c := got[j]
			tones[w.Tone+" "+w.Value[min(len(w.Value), 2):][:0]+w.Key]++
			sub := ""
			if w.Sub != nil {
				sub = *w.Sub
			}
			share := -1.0
			if w.Share != nil {
				share = *w.Share
			}
			if c.Key != w.Key || c.Label != w.Label || c.Value != w.Value || c.Sub != sub || c.Tone != w.Tone || math.Abs(c.Share-share) > 1e-12 {
				t.Errorf("%s: cell %d got %+v, renderer %+v (sub %q share %v)", raw, j, c, w, sub, share)
				bad++
			}
		}
	}
	t.Logf("%d answers, %d read; cells by tone and key %v", cases, read, tones)
}
