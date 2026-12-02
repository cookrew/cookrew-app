package app

import (
	"encoding/json"
	"math/rand/v2"
	"reflect"
	"testing"
)

// The global prompt's pure parts against the renderer's own
// (parity/oracle/prompt.mjs). Each case is {fn, args}; the Go answer is built
// by the matching function in promptOracleGo and compared as JSON.

// promptWords is the pool of strings the cases draw from: ASCII, İ, Σ, CJK, emoji, odd spaces.
var promptWords = []string{"", " ", "Reviewer", "reviewer", "Planner", "re", "rev", "view", "plan", "İstanbul", "istanbul", "i̇st", "ΟΔΟΣ", "οδος",
	"代理人", "代理", "名字很长的代理人", "🚀 launch", "🚀", "Zoë", "zoe", "ﬁle", "fi", "Code-Review", "review/main", "a·b", "a_b", "x\u00a0y", "  pad  ", "Ünïcödé"}

func (r *promptRand) word() string { return promptWords[r.IntN(len(promptWords))] }

type promptRand struct{ *rand.Rand }

func (r *promptRand) words(most int) []string {
	out := []string{}
	for i := r.IntN(most + 1); i > 0; i-- {
		out = append(out, r.word())
	}
	return out
}

type promptCase struct {
	Fn   string `json:"fn"`
	Args []any  `json:"args"`
}

// runPromptOracle sends every case to the oracle and compares its answer with got(case).
func runPromptOracle(t *testing.T, cases []promptCase, got func(promptCase) any) {
	t.Helper()
	in := make([]map[string]any, len(cases))
	for i, c := range cases {
		in[i] = map[string]any{"fn": c.Fn, "args": c.Args}
	}
	lines := oracleRun(t, "prompt.mjs", in)
	bad := 0
	for i, c := range cases {
		g := got(c)
		gb, _ := json.Marshal(g)
		var gv, wv any
		json.Unmarshal(gb, &gv)
		json.Unmarshal(lines[i], &wv)
		if !reflect.DeepEqual(gv, wv) {
			if bad++; bad <= 8 {
				ab, _ := json.Marshal(c.Args)
				t.Errorf("%s %s\n go: %s\n ts: %s", c.Fn, ab, gb, lines[i])
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d cases differ", bad, len(cases))
	}
}

// argsAs decodes a case's args into the pointers given, in order.
func argsAs(t *testing.T, c promptCase, into ...any) {
	t.Helper()
	for i, p := range into {
		b, _ := json.Marshal(c.Args[i])
		if err := json.Unmarshal(b, p); err != nil {
			t.Fatalf("%s arg %d: %v", c.Fn, i, err)
		}
	}
}

func TestWhoPickerMatchesRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(9, 1))}
	statuses := []string{"idle", "working", "waiting", "done", "offline"}
	rowsOf := func() []whoRow {
		rows := []whoRow{}
		for i := r.IntN(9); i > 0; i-- {
			rows = append(rows, whoRow{ID: "a" + string(rune('0'+r.IntN(9))), Name: r.word(), Preset: "Claude Code", Status: statuses[r.IntN(5)], LastActivityAt: float64(r.IntN(5))})
		}
		return rows
	}
	var cases []promptCase
	for i := 0; i < 2500; i++ {
		keys := r.words(5)
		switch i % 8 {
		case 0:
			cases = append(cases, promptCase{"whoMatch", []any{r.word(), r.word()}})
		case 1:
			cases = append(cases, promptCase{"whoFilter", []any{r.words(8), r.word()}})
		case 2:
			cases = append(cases, promptCase{"whoKeys", []any{rowsOf(), rowsOf(), r.words(3)}})
		case 3:
			cases = append(cases, promptCase{"whoStart", []any{keys, r.word()}})
		case 4:
			cur := r.word()
			if len(keys) > 0 && r.IntN(2) == 0 {
				cur = keys[r.IntN(len(keys))]
			}
			cases = append(cases, promptCase{"whoStep", []any{keys, cur, []int{-1, 1}[r.IntN(2)]}})
		case 5:
			cases = append(cases, promptCase{"revealAt", []any{float64(r.IntN(300)), float64(r.IntN(200) + 1), float64(r.IntN(500)), float64(r.IntN(60))}})
		case 6:
			rows := rowsOf()
			cur := ""
			if len(rows) > 0 && r.IntN(2) == 0 {
				cur = rows[r.IntN(len(rows))].ID
			}
			first := []string{"a1", "a3"}[:r.IntN(3)]
			q := ""
			if r.IntN(3) == 0 {
				q = r.word()
			}
			cases = append(cases, promptCase{"pickerRows", []any{rows, cur, first, q}})
		case 7:
			arts := []promptArtifact{{"n1", "Notes", "note", []string{"a1", "a2"}}, {"b1", "Docs", "browser", []string{"a2", "a5"}}}
			full := []string{"", "item", "agent"}[r.IntN(3)]
			if r.IntN(2) == 0 {
				cases = append(cases, promptCase{"latestUser", []any{[]string{"a1", "a2", "a7"}[:r.IntN(4)], rowsOf()}})
			} else {
				cases = append(cases, promptCase{"usersInView", []any{[]string{"agents", "items"}[r.IntN(2)], []float64{-2, -1, -0.4, 0, 1}[r.IntN(5)], full, []string{"n1", "b1", "x"}[r.IntN(3)], arts}})
			}
		}
	}
	runPromptOracle(t, cases, func(c promptCase) any {
		switch c.Fn {
		case "whoMatch":
			var n, q string
			argsAs(t, c, &n, &q)
			return whoMatch(n, q)
		case "whoFilter":
			var names []string
			var q string
			argsAs(t, c, &names, &q)
			return whoFilter(names, q, func(s string) string { return s })
		case "whoKeys":
			var w, rc []whoRow
			var hs []string
			argsAs(t, c, &w, &rc, &hs)
			return whoKeys(w, rc, hs)
		case "whoStart":
			var keys []string
			var cur string
			argsAs(t, c, &keys, &cur)
			return whoStart(keys, cur)
		case "whoStep":
			var keys []string
			var cur string
			var d int
			argsAs(t, c, &keys, &cur, &d)
			return whoStep(keys, cur, d)
		case "revealAt":
			var a, b, cc, d float64
			argsAs(t, c, &a, &b, &cc, &d)
			return revealAt(a, b, cc, d)
		case "pickerRows":
			var rows []whoRow
			var cur, q string
			var first []string
			argsAs(t, c, &rows, &cur, &first, &q)
			w, rc := pickerRows(rows, cur, first, 4, q)
			ids := func(rs []whoRow) []string {
				out := []string{}
				for _, x := range rs {
					out = append(out, x.ID)
				}
				return out
			}
			return []any{ids(w), ids(rc)}
		case "latestUser":
			var owners []string
			var rows []whoRow
			argsAs(t, c, &owners, &rows)
			return latestUser(owners, rows)
		case "usersInView":
			var dir, full, item string
			var v float64
			var arts []promptArtifact
			argsAs(t, c, &dir, &v, &full, &item, &arts)
			return usersInView(dir, v, full, item, arts)
		}
		return nil
	})
}
