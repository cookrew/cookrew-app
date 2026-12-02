package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"testing"
)

type touchStep struct {
	Phase     string  `json:"phase,omitempty"`
	PointerID uint64  `json:"pointerId"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Release   bool    `json:"release,omitempty"`
}

type touchCase struct {
	Steps  []touchStep        `json:"steps,omitempty"`
	Fit    map[string]float64 `json:"fit,omitempty"`
	FrameW float64            `json:"frameW,omitempty"`
	FrameH float64            `json:"frameH,omitempty"`
	X      float64            `json:"x,omitempty"`
	Y      float64            `json:"y,omitempty"`
}

// normalize is a message as JSON reads it back, so ints and floats compare as JS numbers.
func normalize(v any) any {
	b, _ := json.Marshal(v)
	var out any
	json.Unmarshal(b, &out)
	return out
}

func TestTouchGestureMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(5, 9))
	var cases []touchCase
	for i := 0; i < 1500; i++ {
		if i%4 == 3 {
			fit := map[string]float64{"left": float64(r.IntN(40)), "top": float64(r.IntN(40)), "width": float64([]int{0, 320, 390, 800}[r.IntN(4)]), "height": float64([]int{0, 240, 700}[r.IntN(3)])}
			cases = append(cases, touchCase{Fit: fit, FrameW: float64([]int{800, 1600, 390}[r.IntN(3)]), FrameH: float64([]int{600, 1200, 844}[r.IntN(3)]),
				X: float64(r.IntN(900)) - 20 + 0.5, Y: float64(r.IntN(800)) - 20 + 0.25})
			continue
		}
		var steps []touchStep
		for k := 3 + r.IntN(10); k > 0; k-- {
			if r.IntN(12) == 0 {
				steps = append(steps, touchStep{Release: true})
				continue
			}
			steps = append(steps, touchStep{Phase: []string{"start", "start", "move", "move", "move", "end"}[r.IntN(6)],
				PointerID: uint64(1 + r.IntN(3)), X: float64(r.IntN(800)) + 0.5, Y: float64(r.IntN(600))})
		}
		cases = append(cases, touchCase{Steps: steps})
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/touch.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v: %s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n, sent := 0, 0
	for i := 0; sc.Scan(); i++ {
		n++
		c := cases[i]
		var want any
		json.Unmarshal(sc.Bytes(), &want)
		var got any
		if c.Fit != nil {
			x, y := framePoint(c.X, c.Y, c.Fit["left"], c.Fit["top"], c.Fit["width"], c.Fit["height"], c.FrameW, c.FrameH)
			got = normalize(map[string]any{"x": x, "y": y})
		} else {
			var g touchGesture
			var msgs []any
			for _, s := range c.Steps {
				var msg map[string]any
				var ok bool
				if s.Release {
					g, msg, ok = g.release()
				} else {
					g, msg, ok = g.update(s.Phase, s.PointerID, s.X, s.Y)
				}
				if ok {
					msgs = append(msgs, msg)
					sent++
				} else {
					msgs = append(msgs, nil)
				}
			}
			got = normalize(msgs)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("case %d %+v:\n got %s\nwant %s", i, c, mustJSON(got), sc.Text())
		}
	}
	if n != len(cases) || sent < 1000 {
		t.Fatalf("oracle answered %d of %d; %d messages", n, len(cases), sent)
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
