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

func TestTurnViewMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(3, 5))
	pick := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	strs := []any{nil, "", "  ", "Draft the notes", "\n\n  Two lines\nsecond", "<task-notification><summary> Build   passed </summary></task-notification>", "<task-notification><status>done</status>", " <task-notification>x", "Reviewing… (38s · esc to interrupt)", "Thinking (esc to interrupt)", "(esc to interrupt)", "line\u00a0"}
	var cases []map[string]any
	for i := 0; i < 2000; i++ {
		c := map[string]any{"terminalId": "t", "agent": true, "phase": pick("idle", "thinking", "waiting", "replied", "offline"),
			"prompt": pick(strs...), "pendingInput": pick(strs...), "reply": pick(strs...), "title": pick(strs...),
			"lines": []any{pick(strs[1:]...), pick(strs[1:]...), pick("", "  ", "last line")}}
		if r.IntN(4) > 0 {
			g := map[string]any{"status": pick(strs...), "message": pick(strs...)}
			if r.IntN(3) > 0 {
				g["tools"] = []any{"Read a.ts", "Bash ls"}
			}
			c["glance"] = g
		} else {
			c["glance"] = nil
		}
		cases = append(cases, c)
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/turn.mjs")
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
		raw, _ := json.Marshal(cases[i])
		var a Activity
		json.Unmarshal(raw, &a)
		gotB, _ := json.Marshal(TurnViewOf(&a))
		var got, want any
		json.Unmarshal(gotB, &got)
		json.Unmarshal(sc.Bytes(), &want)
		if !reflect.DeepEqual(got, want) {
			if bad++; bad <= 5 {
				t.Errorf("%s\n got %s\nwant %s", raw, gotB, sc.Bytes())
			}
		}
	}
	t.Logf("%d cases, %d differ", len(cases), bad)
}
