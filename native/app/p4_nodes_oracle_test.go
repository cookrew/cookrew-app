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

// The roster row's phase, its unread tick and its status word are the
// renderer's own (agent-rows.ts · buildAgentRows, ink-status.ts ·
// inkStatusOfRow): asked of the real modules on random agents, their prompts
// and replies carrying the scripts that catch a wrong trim.
func TestP4NodesMatchRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(11, 7))
	pick := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	strs := []any{"", " ", "Draft the notes", "İstanbul'da toplantı", "中文提示 · 检查链接", "emoji 🎉🧪 done",
		"Error: 404 not found", "API Error: 500", "stream error: broken", "Connect timeout — check the network",
		"unexpected status 429", "\n  two lines\nsecond  ", "Ready"}
	phases := []any{"idle", "thinking", "waiting", "replied"}

	type rowCase struct {
		roster     []map[string]any
		activities map[string]any
	}
	var rowsIn, statusIn []map[string]any
	for i := 0; i < 1200; i++ {
		n := 1 + r.IntN(3)
		roster := make([]map[string]any, n)
		acts := map[string]any{}
		for j := 0; j < n; j++ {
			id := "t" + string(rune('a'+j))
			roster[j] = map[string]any{"id": id, "name": "Agent " + id, "preset": pick("Codex", "Claude Code", "Shell"), "role": pick(nil, "reviewer"),
				"orch": pick(true, false), "active": pick(true, true, false), "workspaceId": "w", "workspaceName": "Room", "cwd": "~/x", "spawnedAt": 1}
			if r.IntN(4) == 0 {
				continue // no activity at all: a quiet row
			}
			a := map[string]any{"terminalId": id, "agent": true, "phase": pick(phases...), "prompt": pick(strs...), "reply": pick(strs...),
				"pendingInput": pick(nil, "typing"), "turnCount": r.IntN(5), "updatedAt": 1700000000000, "turnStartedAt": 1700000000000,
				"lines": []any{pick(strs[1:]...), pick("", "  ", "last line")}}
			if r.IntN(3) == 0 {
				a["glance"] = map[string]any{"status": pick(strs...), "message": pick(strs...)}
			}
			acts[id] = a
		}
		rowsIn = append(rowsIn, map[string]any{"kind": "row", "roster": roster, "activities": acts, "now": 1700000600000})
	}
	for _, ph := range []string{"working", "waiting", "done", "quiet", "failed", "offline"} {
		for _, unread := range []bool{true, false} {
			statusIn = append(statusIn, map[string]any{"kind": "status", "phase": ph, "unread": unread})
		}
	}

	// Every address kind the control decides on: web, file, an unrenderable
	// file, a scheme that launches something, garbage, and the scripts.
	urls := []string{"https://notes.example/release-notes.html", "http://127.0.0.1:8080/a?b=c#d", "https://例え.jp/中文/🎉.html",
		"https://ﬁle.example/İstanbul", "HTTPS://Notes.Example/A", "https://user:pw@notes.example/x", "about:blank", "",
		"file:///Users/drej/report.html", "file:///tmp/x.PDF", "file:///tmp/run.command", "file:///tmp/noext", "javascript:alert(1)",
		"mailto:a@b.c", "ht\ntps://notes.example/", "  https://notes.example/pad  ", "cookrew://import", "https://notes.example/%zz"}
	var openIn []map[string]any
	for _, u := range urls {
		for _, bridge := range []bool{true, false} {
			openIn = append(openIn, map[string]any{"kind": "openmode", "canBridge": bridge, "url": u})
		}
	}

	// The oracle's own order: rows first, then the status words.
	var answers [][]byte
	ask := func(cases []map[string]any) {
		var in bytes.Buffer
		for _, c := range cases {
			b, _ := json.Marshal(c)
			in.Write(append(b, '\n'))
		}
		cmd := exec.Command("node", "../parity/oracle/p4-nodes.mjs")
		cmd.Stdin = &in
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%v\n%s", err, stderr.String())
		}
		sc := bufio.NewScanner(bytes.NewReader(out))
		sc.Buffer(nil, 1<<24)
		for sc.Scan() {
			answers = append(answers, bytes.Clone(sc.Bytes()))
		}
	}
	ask(rowsIn)
	ask(statusIn)
	ask(openIn)

	bad := 0
	for i, c := range rowsIn {
		raw, _ := json.Marshal(c)
		var in struct {
			Roster []struct {
				ID     string `json:"id"`
				Active bool   `json:"active"`
			} `json:"roster"`
			Activities map[string]json.RawMessage `json:"activities"`
		}
		json.Unmarshal(raw, &in)
		var got []map[string]any
		for _, entry := range in.Roster {
			var a *Activity
			if rawAct, ok := in.Activities[entry.ID]; ok {
				var act Activity
				json.Unmarshal(rawAct, &act)
				a = &act
			}
			hasTurn := a != nil && (a.Prompt != nil || a.Reply != nil)
			if a != nil && !hasTurn {
				for _, l := range a.Lines {
					if jsTrim(l) != "" {
						hasTurn = true
						break
					}
				}
			}
			var tv *TurnView
			if hasTurn {
				v := TurnViewOf(a)
				tv = &v
			}
			got = append(got, map[string]any{"id": entry.ID, "phase": p4AgentPhase(a, entry.Active, tv), "unread": a != nil && a.Phase == "replied", "turn": tv != nil})
		}
		var want any
		json.Unmarshal(answers[i], &want)
		var gots any
		b, _ := json.Marshal(got)
		json.Unmarshal(b, &gots)
		// Compare by id, both sides sorted.
		if !reflect.DeepEqual(sortByID(gots), sortByID(want)) && bad < 3 {
			bad++
			t.Errorf("rows %d: got %v want %v", i, gots, want)
		}
	}
	for i, c := range statusIn {
		var in struct {
			Phase  string `json:"phase"`
			Unread bool   `json:"unread"`
		}
		raw, _ := json.Marshal(c)
		json.Unmarshal(raw, &in)
		var want struct {
			Status string `json:"status"`
		}
		json.Unmarshal(answers[len(rowsIn)+i], &want)
		if got := p4InkStatusOfRow(in.Phase, in.Unread); got != want.Status {
			t.Errorf("status %+v: got %q want %q", in, got, want.Status)
		}
	}
	for i, c := range openIn {
		var in struct {
			CanBridge bool   `json:"canBridge"`
			URL       string `json:"url"`
		}
		raw, _ := json.Marshal(c)
		json.Unmarshal(raw, &in)
		var want struct {
			Mode string `json:"mode"`
		}
		json.Unmarshal(answers[len(rowsIn)+len(statusIn)+i], &want)
		if got := p4ExternalOpenMode(in.CanBridge, in.URL); got != want.Mode {
			t.Errorf("openmode %+v: got %q want %q", in, got, want.Mode)
		}
	}
	if bad > 0 {
		t.Fatalf("%d row cases disagreed with the renderer", bad)
	}
}

// sortByID orders either side of a rows comparison by id, so the two agree
// whatever order each produced them in.
func sortByID(v any) any {
	rows, ok := v.([]any)
	if !ok {
		return v
	}
	out := make([]any, len(rows))
	copy(out, rows)
	for i := 1; i < len(out); i++ {
		for j := i; j > 0; j-- {
			a, _ := out[j].(map[string]any)["id"].(string)
			b, _ := out[j-1].(map[string]any)["id"].(string)
			if a >= b {
				break
			}
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}
