package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

// The full view's pure parts against the TS (parity/oracle/fullview.mjs):
// each generated case goes to both, and the answers must be the same JSON.

type fvCase struct {
	fn   string
	args []any
	got  any
}

func askFullOracle(t *testing.T, cases []fvCase) []json.RawMessage {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, err := json.Marshal(map[string]any{"fn": c.fn, "args": c.args})
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/fullview.mjs")
	cmd.Stdin = &in
	var errb bytes.Buffer
	cmd.Stderr = &errb
	out, err := cmd.Output()
	if err != nil {
		e := errb.String()
		t.Fatalf("oracle: %v\n%s", err, e[max(0, len(e)-1500):])
	}
	var res []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<26)
	for sc.Scan() {
		var line struct{ Out json.RawMessage }
		if err := json.Unmarshal(sc.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
		res = append(res, line.Out)
	}
	if len(res) != len(cases) {
		t.Fatalf("oracle answered %d of %d", len(res), len(cases))
	}
	return res
}

func sameJSON(a any, b json.RawMessage) (bool, string, string) {
	ab, _ := json.Marshal(a)
	var x, y any
	json.Unmarshal(ab, &x)
	json.Unmarshal(b, &y)
	x, y = normal(x), normal(y)
	return reflect.DeepEqual(x, y), string(ab), string(b)
}

type tsBlock struct {
	Index int    `json:"index"`
	ID    string `json:"id"`
}

func toTS(bs []TraceBlock) []tsBlock {
	out := make([]tsBlock, len(bs))
	for i, b := range bs {
		out[i] = tsBlock{b.Ordinal, b.ID}
	}
	return out
}

func randBlocks(r *rand.Rand) []TraceBlock {
	n := r.IntN(12)
	seen := map[int]bool{}
	out := []TraceBlock{}
	for i := 0; i < n; i++ {
		o := 1 + r.IntN(40)
		if seen[o] && r.IntN(2) == 0 {
			continue
		}
		seen[o] = true
		out = append(out, TraceBlock{Ordinal: o, ID: fmt.Sprintf("b%d-%d", o, r.IntN(3))})
	}
	return out
}

func randIDs(r *rand.Rand) []int {
	out := []int{}
	at := 0
	for i := r.IntN(30); i > 0; i-- {
		at += 1 + r.IntN(3)
		out = append(out, at)
	}
	return out
}

func randWords(r *rand.Rand, n int) string {
	parts := []string{"word", "the", " ", "  ", "\n", "\n\n", "\n\n\n", ". ", "! ", "? ", "。", "！ ", "```", "```js\ncode\n```", "x\ty", "长句子", "😀", "\u00a0", "/tmp/a.png", "/x/y\\ z.JPG", "\\", "\\\n", "a.webp", "/b/c.gif", "-", "--", "İ", "_", "Key", "🔒 ", "🔒 ab-c", " \u2003"}
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.WriteString(parts[r.IntN(len(parts))])
	}
	return b.String()
}

func randIndex(r *rand.Rand) []StreamCheckpoint {
	out := []StreamCheckpoint{}
	for i, n := 0, r.IntN(10); i < n; i++ {
		e := StreamCheckpoint{Identity: fmt.Sprintf("id%d", i), Ordinal: i + 1 + r.IntN(2), PromptHead: []string{"", "  ", "Fix the build", "<task-notification>\n<task-id>x</task-id>\n<status>completed</status>\n<summary>Background command done</summary>\n</task-notification>"}[r.IntN(4)], Compacted: r.IntN(3) == 0, RolledBack: r.IntN(5) == 0}
		if r.IntN(2) == 0 {
			e.Marks = &struct {
				Title  *string  `json:"title,omitempty"`
				SeenAt *float64 `json:"seenAt,omitempty"`
			}{}
			title := []string{"", "Sous title", "  "}[r.IntN(3)]
			e.Marks.Title = &title
		}
		if r.IntN(2) == 0 {
			p, q := float64(r.IntN(2_000_000)), float64(r.IntN(9000))
			e.Compaction = &struct {
				PreTokens  *float64 `json:"preTokens,omitempty"`
				PostTokens *float64 `json:"postTokens,omitempty"`
			}{&p, &q}
		}
		if r.IntN(2) == 0 {
			s := "sess"
			e.PreviousSessionID = &s
		}
		out = append(out, e)
	}
	return out
}

func TestFullviewOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(8, 2026))
	var cases []fvCase
	add := func(fn string, got any, args ...any) { cases = append(cases, fvCase{fn, args, got}) }
	for i := 0; i < 400; i++ {
		a, b := randBlocks(r), randBlocks(r)
		ids := randIDs(r)
		add("space", transcriptIdentitySpace(ids, a), ids, toTS(a))
		add("merge", toTS(mergeTrace(mergeTrace(nil, a), b)), toTS(mergeTrace(nil, a)), toTS(b))
		sorted := mergeTrace(nil, a)
		anchor, max := r.IntN(45), 1+r.IntN(8)
		add("evict", toTS(evictTrace(sorted, anchor, max)), toTS(sorted), anchor, max)
		total := r.IntN(40)
		add("prune", toTS(pruneToTotal(sorted, total)), toTS(sorted), total)
		var tail *TraceBlock
		if len(b) > 0 {
			tl := TraceBlock{Ordinal: 99, ID: b[0].ID}
			tail = &tl
		}
		add("live", toTS(withLiveTail(sorted, tail)), toTS(sorted), func() any {
			if tail == nil {
				return nil
			}
			return tsBlock{99, tail.ID}
		}())
		f := []float64{-0.2, 0, 0.25, 0.5, 0.5000001, 1, 1.4, r.Float64()}[r.IntN(8)]
		if id, ok := identityAtFraction(ids, f); ok {
			add("atFrac", id, ids, f)
		} else {
			add("atFrac", nil, ids, f)
		}
		if len(ids) > 0 && r.IntN(4) > 0 {
			id := ids[r.IntN(len(ids))]
			add("fracOf", fractionOfIdentity(ids, id, true), ids, id)
		} else {
			add("fracOf", fractionOfIdentity(ids, 0, false), ids, nil)
		}
		hs := []float64{}
		for j := r.IntN(5); j > 0; j-- {
			hs = append(hs, float64(r.IntN(3))*float64(r.IntN(200)))
		}
		add("refine", refineEstimate(88, hs), 88, hs)
		st, sh, ch := float64(r.IntN(1000)), float64(r.IntN(1500)), float64(r.IntN(600))
		add("bottom", isAtBottom(st, sh, ch), st, sh, ch)
		p := r.IntN(2) == 0
		add("stick", shouldStick(p, st, sh, ch), p, st, sh, ch)
		tops := map[string]float64{}
		off := 0.0
		for j, id := range ids {
			if j < len(ids)-r.IntN(3) {
				tops[fmt.Sprint(id)] = off
			}
			off += float64(r.IntN(120))
		}
		scroll := r.Float64() * (off + 50)
		if id, ok := activeIdentityForOffsets(ids, func(id int) (float64, bool) { v, ok := tops[fmt.Sprint(id)]; return v, ok }, scroll); ok {
			add("active", id, ids, tops, scroll)
		} else {
			add("active", nil, ids, tops, scroll)
		}
		index := randIndex(r)
		want := "nope"
		if len(index) > 0 && r.IntN(4) > 0 {
			want = index[r.IntN(len(index))].Identity
		}
		limit := 1 + r.IntN(25)
		if id, ok := anchorFor(index, want, limit); ok && id != "" {
			add("anchor", id, index, want, limit)
		} else {
			add("anchor", nil, index, want, limit)
		}
		rs := rowsOfIndex(index)
		add("rows", rs, index)
		var rolled []RollbackNote
		for j := r.IntN(3); j > 0; j-- {
			rolled = append(rolled, RollbackNote{FromOrdinal: r.IntN(8), At: 1})
		}
		add("markers", markersOfIndex(index, rolled), index, append([]RollbackNote{}, rolled...))
		for _, row := range rs {
			mode := []string{"precise", "conclusion"}[r.IntN(2)]
			add("title", checkpointRowTitle(row, mode), row, mode)
		}
		ms := float64(r.IntN(10_000_000))
		add("age", ageWords(ms), ms)
		n := float64([]int{r.IntN(1000), r.IntN(1_000_000), r.IntN(90_000_000), 1250, 1050, 2_125_000, 999_950}[r.IntN(7)])
		add("tokens", tokenWords(n), n)
		text := randWords(r, r.IntN(60))
		lim := 3 + r.IntN(40)
		add("split", splitForTranslation(text, lim), text, lim)
		code := []string{"ja", "zh-Hans", "ko", "fr", "ru", "xx", "en"}[r.IntN(7)]
		src := strings.Repeat("word ", r.IntN(20))
		out := []string{"日本語", "plain", "Привет", "한국"}[r.IntN(4)]
		add("echo", looksUntranslated(src, out, code), src, out, code)
		add("pics", imagePathsIn(text), text)
		add("secret", func() any {
			if s := secretNameFrom(text); s != "" {
				return s
			}
			return nil
		}(), text)
		add("slots", secretSlotsOf(text), text)
		taken := []string{"Reviewer note", "reviewer NOTE 2", "Other"}[:r.IntN(4)]
		add("free", freeName("Reviewer note", taken), "Reviewer note", taken)
		var nodes []Card
		tsNodes := []any{}
		for j := r.IntN(4); j > 0; j-- {
			var c Card
			c.Position.X, c.Position.Y = float32(r.IntN(900)-300), float32(r.IntN(900)-300)
			c.Size.Width = float32(r.IntN(700))
			nodes = append(nodes, c)
			tsNodes = append(tsNodes, map[string]any{"position": map[string]any{"x": c.Position.X, "y": c.Position.Y}, "size": map[string]any{"width": c.Size.Width, "height": 1}})
		}
		x, y := nextSpot(nodes)
		add("spot", map[string]float64{"x": x, "y": y}, tsNodes)
	}
	res := askFullOracle(t, cases)
	bad := 0
	for i, c := range cases {
		if ok, g, w := sameJSON(c.got, res[i]); !ok {
			bad++
			if bad <= 12 {
				a, _ := json.Marshal(c.args)
				t.Errorf("%s%s\n  go: %s\n  ts: %s", c.fn, a, g, w)
			}
		}
	}
	t.Logf("%d cases, %d differ", len(cases), bad)
}
