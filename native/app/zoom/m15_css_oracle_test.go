package zoom

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"os/exec"
	"testing"
)

// Chrome plays the renderer's CSS motion (parity/oracle/motion-css.mjs reads
// the rules out of zoom.css and workspace-wall.css): every sample below is
// asked of an animation held at that time, and of this port. Skipped where
// node or Chrome is missing.

type m15CSSAnswer struct {
	Opacity, Angle, Scale, TX, TY float64
}

func TestM15CSSOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(15, 4))
	type sample struct {
		name string
		ms   float64
	}
	durations := map[string]float64{"blink": 1200, "lap": 1800, "beads": 9000, "watch": 2000, "halo": 2400, "card": 150, "wallMove": 300, "wallFade": 240}
	var cases []oracleCase
	var samples []sample
	for _, name := range []string{"blink", "lap", "beads", "watch", "halo", "card", "wallMove", "wallFade"} {
		d := durations[name]
		for _, ms := range []float64{0, d / 4, d / 2, d * 3 / 4, d, d * 7 / 5, d * 2} {
			cases = append(cases, oracleCase{"css", map[string]any{"name": name, "ms": ms}})
			samples = append(samples, sample{name, ms})
		}
		for i := 0; i < 12; i++ {
			ms := r.Float64() * d * 2.2
			cases = append(cases, oracleCase{"css", map[string]any{"name": name, "ms": ms}})
			samples = append(samples, sample{name, ms})
		}
	}
	if _, err := exec.LookPath("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); err != nil {
		t.Skip("Chrome not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../../parity/oracle/motion-css.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	var answers []m15CSSAnswer
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		var a m15CSSAnswer
		if err := json.Unmarshal(sc.Bytes(), &a); err != nil {
			t.Fatalf("answer %q: %v", sc.Text(), err)
		}
		answers = append(answers, a)
	}
	if len(answers) != len(samples) {
		t.Fatalf("oracle answered %d of %d", len(answers), len(samples))
	}
	// What each name shows: opacity, angle in degrees, scale.
	shows := func(s sample) (opacity, angle, scale float64) {
		scale = 1
		switch s.name {
		case "blink":
			opacity = M15InkBlink(s.ms)
		case "lap":
			angle = M15InkLap(s.ms)
		case "beads":
			angle = M15InkBeads(s.ms)
		case "watch":
			opacity = M15InkWatch(s.ms)
		case "halo":
			scale, opacity = M15Halo(s.ms)
		case "card":
			e := M15CSSEaseOut.At(math.Max(0, math.Min(1, s.ms/150)))
			opacity, scale = e, 0.96+0.04*e
		case "wallMove":
			// The screen's move read through the scale field: 1000px of it.
			scale = 1000 * M15WallMove(s.ms)
		case "wallFade":
			opacity = 1 - M15WallFade(s.ms)
		}
		return
	}
	for i, s := range samples {
		a := answers[i]
		opacity, angle, scale := shows(s)
		where := fmt.Sprintf("%s at %gms", s.name, s.ms)
		// Each name is compared on what it animates (the others sit at their rest).
		switch s.name {
		case "blink", "watch", "halo", "card", "wallFade":
			if math.Abs(a.Opacity-opacity) > 1e-3 {
				t.Fatalf("%s: opacity %v, port %v", where, a.Opacity, opacity)
			}
		}
		switch s.name {
		case "halo", "card", "wallMove":
			if math.Abs(a.Scale-scale) > 1e-3 {
				t.Fatalf("%s: scale %v, port %v", where, a.Scale, scale)
			}
		}
		// A turn is read back from a rotation matrix (360 is 0, 90 is a quarter
		// of the sine's sign): compared as the turn itself, not its degrees.
		if s.name == "lap" || s.name == "beads" {
			rad := func(deg float64) float64 { return deg * math.Pi / 180 }
			if math.Abs(math.Cos(rad(a.Angle))-math.Cos(rad(angle))) > 1e-3 || math.Abs(math.Sin(rad(a.Angle))-math.Sin(rad(angle))) > 1e-3 {
				t.Fatalf("%s: angle %v, port %v", where, a.Angle, angle)
			}
		}
	}
}
