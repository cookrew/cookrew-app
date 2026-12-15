package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

// normal drops what one side writes and the other leaves out: nulls, false, "" and [].
func normal(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, e := range x {
			e = normal(e)
			switch y := e.(type) {
			case nil:
				continue
			case bool:
				if !y {
					continue
				}
			case string:
				if y == "" {
					continue
				}
			case []any:
				if len(y) == 0 {
					continue
				}
			}
			out[k] = e
		}
		return out
	case []any:
		for i := range x {
			x[i] = normal(x[i])
		}
		return x
	}
	return v
}

func askOracle(t *testing.T, queries []any) [][]byte {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, q := range queries {
		b, _ := json.Marshal(q)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/transcript.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	var lines [][]byte
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<24)
	for sc.Scan() {
		lines = append(lines, append([]byte(nil), sc.Bytes()...))
	}
	return lines
}

func same(t *testing.T, what string, got any, want []byte) bool {
	t.Helper()
	gb, _ := json.Marshal(got)
	var g, w any
	json.Unmarshal(gb, &g)
	json.Unmarshal(want, &w)
	if reflect.DeepEqual(normal(g), normal(w)) {
		return true
	}
	t.Errorf("%s\n got %s\nwant %s", what, gb, want)
	return false
}

var mdBits = []string{"plain words", "`code`", "``", "**bold**", "__strong__", "*em*", "_em_", "snake_case_word", "a*b", "**open", "*", "_", "`open",
	"# Head", "###### six", "####### seven", "- item", "* star", "+ plus", "1. one", "2) two", "  - indented", "```", "```go", "```  ", "| a | b |", "|---|:-:|", "| x | `y|z` |",
	"a \\| b | c", "", "  ", "中文 **粗** 字", "emoji 🍳 `x`", "line\u2028sep", "- \u3000full", "#\u00a0nbsp", "\r\n", "1.no", "-no",
	// links: a web page in words; the refusals stay words
	"[a (https://x.io)", "[run 1](https://github.com/c/runs/1)", "[**b**](https://e.com/a?b=1)", "[x](javascript:1)",
	"[]()", "[x] (y)", "[x](https://a b)", "[x](", "[x](https://unclosed", "[`c`](https://x.io/_p_)"}

func TestMarkdownMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(7, 11))
	var docs []string
	for i := 0; i < 1500; i++ {
		n := 1 + r.IntN(8)
		var lines []string
		for k := 0; k < n; k++ {
			a, b := mdBits[r.IntN(len(mdBits))], mdBits[r.IntN(len(mdBits))]
			lines = append(lines, a+[]string{"", " ", "**", "_"}[r.IntN(4)]+b)
		}
		docs = append(docs, strings.Join(lines, "\n"))
	}
	var qs []any
	for _, d := range docs {
		qs = append(qs, map[string]string{"md": d})
	}
	bad := 0
	for i, want := range askOracle(t, qs) {
		if !same(t, docs[i], ParseMarkdown(docs[i]), want) {
			if bad++; bad > 4 {
				t.FailNow()
			}
		}
	}
	t.Logf("%d documents", len(docs))
}

func TestChatFoldMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 9))
	replies := []string{"", "Done.", "First I read it.\nThen the answer.", "中文的回答，带 emoji 🍳 和更多字", "  spaced  \n\n  ", "words before\n\nand after the calls"}
	var blocks []TraceBlock
	for i := 0; i < 1500; i++ {
		reply := replies[r.IntN(len(replies))]
		n := float64(len(u16Of(reply)))
		b := TraceBlock{ID: "b", Prompt: "p", Reply: reply, Activity: []ToolCall{}}
		for k := r.IntN(4); k > 0; k-- {
			c := ToolCall{Tool: []string{"Read", "Bash"}[r.IntN(2)], Args: []string{"", "a.ts", "ls -la"}[r.IntN(3)], Result: "r"}
			if r.IntN(4) > 0 {
				at := float64(r.IntN(int(n)+4)) - 1
				c.At = &at
			}
			b.Activity = append(b.Activity, c)
		}
		for k := r.IntN(3); k > 0; k-- {
			b.Thoughts = append(b.Thoughts, Thought{At: float64(r.IntN(int(n) + 2)), Calls: r.IntN(len(b.Activity) + 1), Text: "hmm\nmore"})
		}
		if r.IntN(3) == 0 && n > 2 {
			a := float64(r.IntN(int(n)))
			b.Added = append(b.Added, AddedPrompt{At: a, Calls: r.IntN(len(b.Activity) + 1), Thoughts: r.IntN(len(b.Thoughts) + 1), Text: "also this", Command: r.IntN(2) == 0})
			if b.Added[0].Thoughts > len(b.Thoughts) {
				b.Added[0].Thoughts = len(b.Thoughts)
			}
		}
		f := r.IntN(2) == 0
		b.Final = &f
		blocks = append(blocks, b)
	}
	var qs []any
	for _, b := range blocks {
		qs = append(qs, map[string]any{"block": b})
	}
	bad := 0
	for i, want := range askOracle(t, qs) {
		type legOut struct {
			ChatLeg
			Label string `json:"label"`
			Now   string `json:"now,omitempty"`
		}
		var got []legOut
		for _, leg := range ChatLegsOf(blocks[i]) {
			got = append(got, legOut{leg, ChatFoldLabel(leg.Fold.Thoughts, leg.Fold.Tools), LatestStepLine(leg.Fold.Steps)})
		}
		raw, _ := json.Marshal(blocks[i])
		if !same(t, string(raw), got, want) {
			if bad++; bad > 4 {
				t.FailNow()
			}
		}
	}
	t.Logf("%d turns", len(blocks))
}
