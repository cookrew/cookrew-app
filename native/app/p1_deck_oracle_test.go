package app

import (
	"bufio"
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"testing"
)

var p1PoseRe = regexp.MustCompile(`^translateX\(calc\((-?[0-9.]+)% \+ (-?[0-9.]+)px\)\)$`)

// p1-deck.mjs (stage/deck.ts) against p1_deck_logic.go on random cases.
func TestP1DeckOracle(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("no node")
	}
	cmd := exec.Command("node", "../parity/oracle/p1-deck.mjs")
	cmd.Stderr = os.Stderr
	in, _ := cmd.StdinPipe()
	outPipe, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { in.Close(); cmd.Wait() }()
	out := bufio.NewReader(outPipe)
	r := rand.New(rand.NewSource(23))
	const cases = 3000
	for i := 0; i < cases; i++ {
		count := 1 + r.Intn(30)
		at := r.Intn(count)
		drag := (r.Float64()*2 - 1) * []float64{0.3, 0.6, 1.2}[r.Intn(3)]
		if r.Intn(8) == 0 {
			drag = []float64{0.5, -0.5, 0, 1, -1}[r.Intn(5)]
		}
		flick := r.Intn(3) - 1
		pose := math.Round((r.Float64()*2.4-1.2)*1000) / 1000
		if r.Intn(10) == 0 {
			pose = []float64{1.05, -1.05, 1.06, 0, 1, -1}[r.Intn(6)]
		}
		max := []int{7, 11}[r.Intn(2)]
		current := r.Intn(count)
		line, _ := json.Marshal(map[string]any{"settle": []any{drag, flick, at, count}, "pose": pose, "pager": []int{count, current, max}})
		in.Write(append(line, '\n'))
		raw, err := out.ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var want struct {
			Settle int
			Pose   struct {
				Transform string
				Hidden    bool
			}
			Window struct{ From, To int }
			Edges  []int
		}
		json.Unmarshal(raw, &want)
		if g := p1SettleStep(drag, flick, at, count); g != want.Settle {
			t.Fatalf("case %d settleStep(%v,%d,%d,%d) = %d, want %d", i, drag, flick, at, count, g, want.Settle)
		}
		m := p1PoseRe.FindStringSubmatch(want.Pose.Transform)
		if m == nil {
			t.Fatalf("case %d: transform %q", i, want.Pose.Transform)
		}
		pct, _ := strconv.ParseFloat(m[1], 64)
		px, _ := strconv.ParseFloat(m[2], 64)
		x, shown := p1SheetPose(pose, 100)
		if math.Abs(x-(pct+px)) > 0.011 || shown == want.Pose.Hidden {
			t.Fatalf("case %d sheetPose(%v): x %v shown %v, want %v%%+%vpx hidden %v", i, pose, x, shown, pct, px, want.Pose.Hidden)
		}
		from, to := p1PagerWindow(count, current, max)
		if from != want.Window.From || to != want.Window.To {
			t.Fatalf("case %d pagerWindow(%d,%d,%d) = %d,%d want %+v", i, count, current, max, from, to, want.Window)
		}
		for j, e := range want.Edges {
			if g := p1PagerEdge(from+j, from, to, count); g != e {
				t.Fatalf("case %d pagerEdge(%d) = %d, want %d", i, from+j, g, e)
			}
		}
	}
	t.Logf("%d cases agree", cases)
}
