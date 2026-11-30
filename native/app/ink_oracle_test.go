package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

func TestBrushMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	type c struct {
		name string
		o    brushOpts
	}
	var cases []c
	for _, h := range []string{"shell", "claude"} {
		for _, status := range []string{"idle", "working", "waiting", "done", "offline"} {
			for _, w := range []string{"large", "regular", "small", "mini"} {
				for seed := 5.0; seed <= 27; seed++ {
					for _, s := range statusStrokes(h, status, w, seed) {
						cases = append(cases, c{s.name, s.o})
					}
				}
			}
		}
	}
	var in bytes.Buffer
	for _, x := range cases {
		b, _ := json.Marshal(map[string]any{"name": x.name, "opts": map[string]float64{"width": x.o.width, "dry": x.o.dry, "seed": x.o.seed}})
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/ink.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<24)
	bad := 0
	for i := 0; sc.Scan(); i++ {
		var want struct{ Body, Bristles, R, X, Y string }
		json.Unmarshal(sc.Bytes(), &want)
		got := brushPath(cases[i].name, cases[i].o)
		// The drop's radius is a sum of sines: V8's and Go's differ in the last place (1e-15 of a DIP).
		r, _ := strconv.ParseFloat(want.R, 64)
		x, _ := strconv.ParseFloat(want.X, 64)
		y, _ := strconv.ParseFloat(want.Y, 64)
		if got.body != want.Body || got.bristles != want.Bristles || math.Abs(got.r-r) > 1e-12 || math.Abs(got.dropX-x) > 1e-12 || math.Abs(got.dropY-y) > 1e-12 {
			if bad++; bad <= 3 {
				t.Errorf("%s %+v: r %s/%s x %s/%s body equal %v bristles equal %v", cases[i].name, cases[i].o, jsNum(got.r), want.R, jsNum(got.dropX), want.X, got.body == want.Body, got.bristles == want.Bristles)
				if got.body != want.Body {
					for j := range min(len(got.body), len(want.Body)) {
						if got.body[j] != want.Body[j] {
							t.Logf("  body differs at %d: …%s… vs …%s…", j, got.body[max(0, j-20):min(len(got.body), j+20)], want.Body[max(0, j-20):min(len(want.Body), j+20)])
							break
						}
					}
				}
			}
		}
	}
	t.Logf("%d strokes, %d differ", len(cases), bad)
}

// Re-inking the template for its own seed at its own weight changes nothing,
// and for another seed it changes the strokes and only them.
func TestReinkTemplates(t *testing.T) {
	avatarsOnce.Do(loadAvatars)
	for key, svg := range avatars.SVG {
		h, status := splitKey(key)
		s0 := seedOf("parity-" + h)
		if got := reink(svg, h, status, s0, s0, "large"); got != svg {
			t.Fatalf("%s: identity changed it", key)
		}
		other := s0 + 3
		if other > 27 {
			other -= 10
		}
		got := reink(svg, h, status, s0, other, "small")
		back := reink(got, h, status, other, s0, "large")
		strokes := len(statusStrokes(h, status, "large", s0))
		if strokes > 0 && got == svg {
			t.Errorf("%s: %d strokes, nothing re-inked", key, strokes)
		}
		if strings.Count(got, "<circle") != strings.Count(svg, "<circle") || strings.Count(got, `cx="50"`) != strings.Count(svg, `cx="50"`) {
			t.Errorf("%s: the disc's circles were touched", key)
		}
		_ = back
	}
}
