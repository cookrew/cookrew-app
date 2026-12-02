package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand"
	"os/exec"
	"testing"
)

// The entries' pure logic against the renderer's own expressions
// (parity/oracle/entries.mjs): WhoPicker's open-now filter and the board's
// refusal to tick another workspace's agent.

func askEntriesOracle(t *testing.T, calls []oracleCall) []json.RawMessage {
	t.Helper()
	var in bytes.Buffer
	for _, c := range calls {
		line, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/entries.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	var answers []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<26)
	for sc.Scan() {
		var a struct{ Out json.RawMessage }
		if err := json.Unmarshal(sc.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		answers = append(answers, a.Out)
	}
	if len(answers) != len(calls) {
		t.Fatalf("oracle answered %d of %d", len(answers), len(calls))
	}
	return answers
}

// Pieces of a search: the title's own starts in every case, the letters that
// fold oddly (dotted İ, final sigma, ß, ligatures), CJK, emoji with joiners,
// and the whitespace JS trims (NBSP, BOM, line separators) and does not (ZWSP).
var entryPieces = []string{"", "o", "O", "op", "OPEN", "open", "open ", "open n", "Open Now", "OPEN NOW", "open now", "open now!", "open  now",
	"İ", "i̇", "Σ", "ς", "ß", "ﬃ", "中文", "打开", "🚀", "👩‍💻", "ö", "Ö", " ", "\t", "\n", "\u00a0", "\ufeff", "\u2028", "\u200b", "\u3000", "x"}

func TestEntriesMatchRenderer(t *testing.T) {
	r := rand.New(rand.NewSource(16))
	pick := func() string {
		var b []byte
		for n := r.Intn(4); n >= 0; n-- {
			b = append(b, entryPieces[r.Intn(len(entryPieces))]...)
		}
		return string(b)
	}
	var calls []oracleCall
	var ours []any
	for _, p := range entryPieces {
		calls = append(calls, oracleCall{Fn: "openNowShown", Args: []any{p}})
		ours = append(ours, openNowShown(p))
	}
	for range 3000 {
		q := pick()
		calls = append(calls, oracleCall{Fn: "openNowShown", Args: []any{q}})
		ours = append(ours, openNowShown(q))
	}
	workspaces := []string{"", "demo-ws", "ws-İ", "工作区", "🚀ws", "demo-ws "}
	for range 3000 {
		active, row := workspaces[r.Intn(len(workspaces))], workspaces[r.Intn(len(workspaces))]
		name, wsName := pick(), pick()
		calls = append(calls, oracleCall{Fn: "clipRefusal", Args: []any{active, row, name, wsName}})
		var want any
		if say := boardClipRefusal(active, row, name, wsName); say != "" {
			want = say
		}
		ours = append(ours, want)
	}
	answers := askEntriesOracle(t, calls)
	bad := 0
	for i, a := range answers {
		mine, _ := json.Marshal(ours[i])
		var x, y any
		json.Unmarshal(a, &x)
		json.Unmarshal(mine, &y)
		if mustJSON(x) != mustJSON(y) {
			if bad++; bad <= 10 {
				t.Errorf("%s%q: renderer %s, port %s", calls[i].Fn, calls[i].Args, a, mine)
			}
		}
	}
	t.Logf("%d cases, %d differ", len(calls), bad)
}
