package source

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"testing"
)

// randomMsg is a socket text of the kinds the view sends, sometimes not one at all.
func randomMsg(r *rand.Rand) string {
	kinds := []string{"move", "move", "wheel", "wheel", "pinch", "touchmove", "touchstart", "touchend", "down", "up", "tap", "key", "text", "compose", "paste", "vack", "visibility"}
	m := map[string]any{"t": kinds[r.IntN(len(kinds))]}
	pick := func(vals ...any) any { return vals[r.IntN(len(vals))] }
	switch m["t"] {
	case "move":
		m["x"], m["y"] = float64(r.IntN(900)), float64(r.IntN(700))/10
		if r.IntN(2) == 0 {
			m["buttons"] = pick(1, 2, 4)
		}
		if r.IntN(3) == 0 {
			m["mods"] = pick(1, 8)
		}
	case "wheel":
		m["x"], m["y"], m["dy"] = 1, 2, pick(-120, 3.5, 40, 0.1)
		if r.IntN(2) == 0 {
			m["dx"] = pick(5, -2.25)
		}
		if r.IntN(3) == 0 {
			m["mods"] = 2
		}
	case "pinch":
		m["x"], m["y"], m["scale"] = 3, 4, pick(1.1, 0.9, 1.5)
	case "touchmove", "touchstart":
		if r.IntN(2) == 0 {
			m["points"] = []any{map[string]any{"id": 0, "x": 1, "y": 2}, map[string]any{"id": 1, "x": 3, "y": 4}}
		} else {
			m["x"], m["y"] = 5, 6
		}
	case "vack":
		m["n"] = pick(1, 4, 9)
	case "key":
		m["key"] = "Enter"
	case "text", "compose", "paste":
		m["text"] = pick("a", "héllo", "")
	}
	if r.IntN(4) == 0 {
		m["revision"] = r.IntN(4)
	}
	switch r.IntN(25) {
	case 0:
		return "garbage"
	case 1:
		return `{"x":1,"t":"move"}` // not t-first: no message to the outbox
	}
	return encodeMsg(m)
}

type outboxCase struct {
	Op    string           `json:"op"`
	A     string           `json:"a,omitempty"`
	B     string           `json:"b,omitempty"`
	Text  string           `json:"text,omitempty"`
	Batch []map[string]any `json:"batch,omitempty"`
	Check map[string]any   `json:"check,omitempty"`
}

func TestBridgeOutboxMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(7, 7))
	var cases []outboxCase
	for i := 0; i < 2400; i++ {
		switch i % 3 {
		case 0:
			a, b := randomMsg(r), randomMsg(r)
			// Half the pairs are of one kind, where folding is decided.
			pair := r.IntN(2) == 0
			for try := 0; pair && try < 40 && readMsg(a) != nil && (readMsg(b) == nil || readMsg(b)["t"] != readMsg(a)["t"]); try++ {
				b = randomMsg(r)
			}
			cases = append(cases, outboxCase{Op: "coalesce", A: a, B: b})
		case 1:
			cases = append(cases, outboxCase{Op: "aimed", Text: randomMsg(r)})
		default:
			var batch []map[string]any
			for k := r.IntN(6); k >= 0; k-- {
				batch = append(batch, map[string]any{"text": randomMsg(r), "at": float64(10000 + r.IntN(6000))})
			}
			check := map[string]any{"now": float64(14000 + r.IntN(4000)), "keysHeld": r.IntN(4) == 0,
				"heardAt": float64([]int{-1, 9000, 12000}[r.IntN(3)]), "until": float64([]int{-1, 11000, 15000}[r.IntN(3)])}
			cases = append(cases, outboxCase{Op: "strip", Batch: batch, Check: check})
		}
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../../parity/oracle/bridge-outbox.mjs")
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n := 0
	for i := 0; sc.Scan(); i++ {
		n++
		c := cases[i]
		var got any
		switch c.Op {
		case "coalesce":
			if s, ok := coalesceInput(c.A, c.B); ok {
				got = s
			}
			var want *string
			json.Unmarshal(sc.Bytes(), &want)
			if (want == nil) != (got == nil) || (want != nil && *want != got.(string)) {
				t.Fatalf("coalesce %s + %s: got %v want %s", c.A, c.B, got, sc.Text())
			}
			continue
		case "aimed":
			got = aimedInput(c.Text)
		default:
			items := make([]outboxItem, len(c.Batch))
			for k, b := range c.Batch {
				items[k] = outboxItem{text: b["text"].(string), at: int64(b["at"].(float64))}
			}
			check := staleCheck{now: int64(c.Check["now"].(float64)), keysHeld: c.Check["keysHeld"].(bool),
				heardAt: int64(c.Check["heardAt"].(float64)), until: int64(c.Check["until"].(float64))}
			stripped, held := stripStale(items, check)
			texts := make([]any, len(stripped))
			for k, it := range stripped {
				texts[k] = it.text
			}
			got = map[string]any{"items": texts, "keysHeld": held}
		}
		var want any
		json.Unmarshal(sc.Bytes(), &want)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("%s %+v: got %v want %v", c.Op, c, got, want)
		}
	}
	if n != len(cases) {
		t.Fatalf("oracle answered %d of %d", n, len(cases))
	}
	// The cases must reach the folds and the blanks, not only the refusals.
	folded, blanked := 0, 0
	for _, c := range cases {
		if s, ok := coalesceInput(c.A, c.B); c.Op == "coalesce" && ok && s != c.B {
			folded++
		}
		if c.Op == "strip" {
			for _, b := range c.Batch {
				if b["text"] != "" && aimedInput(b["text"].(string)) && int64(b["at"].(float64)) < int64(c.Check["now"].(float64))-bridgeInputStaleMS {
					blanked++
				}
			}
		}
	}
	if folded < 20 || blanked < 20 {
		t.Fatalf("thin cases: %d merged folds, %d stale presses", folded, blanked)
	}
}
