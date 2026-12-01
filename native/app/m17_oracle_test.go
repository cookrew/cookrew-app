package app

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"math/rand/v2"
	"os"
	"os/exec"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// M17's pure logic against the TS (parity/oracle/m17.mjs): the refusal's words
// and its sentence, a launch failure, another machine's cards read, the calls
// a card makes, the activity log folded and its inbox, and the bar's own words
// and places.

type m17Q struct {
	fn string
	q  map[string]any
	// got builds this side's answer for the query, as JSON.
	got func() any
}

func runM17Oracle(t *testing.T, qs []m17Q) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, one := range qs {
		q := map[string]any{"fn": one.fn}
		for k, v := range one.q {
			q[k] = v
		}
		b, _ := json.Marshal(q)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/m17.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<22)
	for i := 0; sc.Scan(); i++ {
		if i >= len(qs) {
			t.Fatalf("more answers than questions")
		}
		var ans struct {
			OK    any    `json:"ok"`
			Error string `json:"error"`
		}
		if err := json.Unmarshal(sc.Bytes(), &ans); err != nil {
			t.Fatalf("answer %d: %v", i, err)
		}
		if ans.Error != "" {
			t.Fatalf("%s: oracle failed: %s", qs[i].fn, ans.Error)
		}
		got, _ := json.Marshal(qs[i].got())
		var mine any
		if err := json.Unmarshal(got, &mine); err != nil {
			t.Fatalf("%s: this side: %v", qs[i].fn, err)
		}
		if !reflect.DeepEqual(mine, ans.OK) {
			qb, _ := json.Marshal(qs[i].q)
			t.Fatalf("%s %s\n got %s\nwant %s", qs[i].fn, qb, got, sc.Bytes()[len(`{"ok":`):max(0, len(sc.Bytes())-1)])
		}
	}
}

func m17Str(s string) *string { return &s }

func TestM17TurnFailure(t *testing.T) {
	heads := []string{"API Error: 500 boom", "stream error: reset", "unexpected status 503", "Error: 400 bad request", "■ API Error (429)", "ok, all done", "## Error 404 page added", "API error handling is fixed", "   ", "⏺ Error: 401 Unauthorized", "✗ stream error: İstanbul", "中文 API Error: 500 服务错误", "😀 Error: 500", "!!!", "●", "  ⏺ raw  ", "API Error: 5"}
	tails := []string{"", "\nsecond line", "\n\n  third  ", " — with İ and 🍳 emoji", strings.Repeat("x", 250), strings.Repeat("🍳", 150), "\n" + strings.Repeat("中", 210)}
	r := rand.New(rand.NewPCG(17, 5))
	var qs []m17Q
	for i := 0; i < 1200; i++ {
		head := heads[r.IntN(len(heads))]
		text := head + tails[r.IntN(len(tails))]
		reply := m17Str(text)
		lines := []string{}
		var replyArg *string
		if r.IntN(3) == 0 {
			replyArg = nil
			for k := r.IntN(4); k > 0; k-- {
				lines = append(lines, heads[r.IntN(len(heads))]+tails[r.IntN(len(tails))])
			}
			lines = append(lines, "  ")
		} else {
			replyArg = reply
		}
		turn := map[string]any{"reply": nil, "lines": nil}
		if replyArg != nil {
			turn["reply"] = *replyArg
		}
		if replyArg == nil {
			turn["lines"] = lines
		}
		rp, ls := replyArg, lines
		qs = append(qs, m17Q{"turnFailure", map[string]any{"turn": turn}, func() any { return m17TurnFailure(rp, ls) }})
	}
	runM17Oracle(t, qs)
}

func TestM17RefusalKind(t *testing.T) {
	statuses := []string{"401", "403", "429", "500", "502", "503", "400", "404", "5021", ""}
	words := []string{"API Error: ", "stream error: ", "unexpected status ", "Error: ", "connect ECONNREFUSED ", "timed out ", "network down ", "fetch failed ", "ENOTFOUND ", "服务错误 ", "İstanbul ", "🍳 ", ""}
	r := rand.New(rand.NewPCG(17, 6))
	var qs []m17Q
	for i := 0; i < 800; i++ {
		raw := words[r.IntN(len(words))] + statuses[r.IntN(len(statuses))] + words[r.IntN(len(words))]
		qs = append(qs, m17Q{"refusalKind", map[string]any{"raw": raw}, func() any { return m17RefusalKind(raw) }})
	}
	runM17Oracle(t, qs)
}

func TestM17RefusedCopy(t *testing.T) {
	qs := []m17Q{{"refusedCopy", map[string]any{}, func() any { return m17RefusedCopy }}}
	runM17Oracle(t, qs)
}

func TestM17LaunchFailureOf(t *testing.T) {
	kinds := append([]string{"nonsense", ""}, m17LaunchKinds...)
	r := rand.New(rand.NewPCG(17, 7))
	var qs []m17Q
	raws := []string{"null", "{}", "[]", `{"failure":null}`, `"x"`, `{"failure":{}}`}
	for i := 0; i < 800; i++ {
		f := map[string]any{"kind": kinds[r.IntN(len(kinds))], "why": []any{"it cannot start", "文件夹不存在 /Users/x", "😀 why İ", "", 7}[r.IntN(5)],
			"fix": []any{"make it", "做点什么", 5, ""}[r.IntN(4)], "blocked": r.IntN(2) == 0}
		if r.IntN(2) == 0 {
			f["exitCode"] = []any{nil, 1, -3, 1.5, "x"}[r.IntN(5)]
		}
		if r.IntN(2) == 0 {
			f["at"] = []any{1.5, 0, "x", nil}[r.IntN(4)]
		}
		if r.IntN(2) == 0 {
			var lines []any
			for k := r.IntN(16); k > 0; k-- {
				lines = append(lines, []any{"line", strings.Repeat("中", 450), "🍳", 5}[r.IntN(4)])
			}
			f["lastLines"] = lines
		}
		body := map[string]any{"failure": f}
		if r.IntN(5) == 0 {
			body = map[string]any{"failure": nil}
		}
		b, _ := json.Marshal(body)
		raws = append(raws, string(b))
	}
	for _, raw := range raws {
		raw := raw
		qs = append(qs, m17Q{"launchFailureOf", map[string]any{"body": json.RawMessage(raw)}, func() any { return m17LaunchFailureOfBody(json.RawMessage(raw)) }})
	}
	runM17Oracle(t, qs)
}

func TestM17RemoteCards(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 8))
	str := func(xs ...string) string { return xs[r.IntN(len(xs))] }
	anyOf := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	raws := []string{"null", "[]", "{}", `{"cards":[],"workspaces":[]}`, `{"cards":[1],"workspaces":[null]}`, `{"cards":{},"workspaces":[]}`}
	for i := 0; i < 500; i++ {
		var cards []any
		for k := r.IntN(4); k > 0; k-- {
			card := map[string]any{"id": anyOf("a1", "", 5), "name": str("Alma", "", "İpek 🍳"), "preset": str("alma", "claude"), "orch": r.IntN(2) == 0,
				"workspace": map[string]any{"id": str("w1", ""), "name": str("Cookrew", "")},
				"status":    str("idle", "working", "waiting", "done", "offline", "bogus"),
				"word":      str("resting", "", "需要你"), "browsers": r.IntN(3), "notes": anyOf(0, 2, -1, "x")}
			if r.IntN(2) == 0 {
				card["about"] = str("a reply", "", "中文回复")
			}
			if r.IntN(2) == 0 {
				card["words"] = map[string]any{"text": str("latest words", ""), "tone": str("working", "waiting", "done", "x"), "full": str("all of it", "")}
			}
			if r.IntN(2) == 0 {
				var items []any
				for j := r.IntN(3); j > 0; j-- {
					items = append(items, map[string]any{"id": str("i1", ""), "kind": str("browser", "note", "x"), "title": str("Page", ""),
						"host": str("example.com", ""), "tint": str("#abc", "#aabbccdd", "url(x)", ""), "initial": str("P", "😀"), "use": str("computer", "phone", "hardware", "x")})
				}
				card["items"] = items
			}
			if r.IntN(2) == 0 {
				var opts []any
				for j := r.IntN(4); j > 0; j-- {
					o := map[string]any{"key": str("1", "", "patchy"), "label": str("Yes", "", "是 🍳"), "detail": str("detail", "")}
					if r.IntN(2) == 0 {
						o["role"] = str("toggle", "type", "submit", "chat", "x")
					}
					if r.IntN(2) == 0 {
						o["checked"] = r.IntN(2) == 0
					}
					opts = append(opts, o)
				}
				choice := map[string]any{"id": str("c1", "", strings.Repeat("x", 16001)), "kind": str("menu", "yn", "x"), "question": str("How?", "", "怎么办"), "options": opts,
					"cursor": anyOf("0", "-1", "x"), "sub": str("sub", "")}
				if r.IntN(2) == 0 {
					choice["steps"] = map[string]any{"done": str("1", "-1"), "total": str("3", "2")}
				}
				if r.IntN(2) == 0 {
					choice["about"] = map[string]any{"title": str("Plan", ""), "notes": []any{"n"}, "body": []any{"b"}, "partial": r.IntN(2) == 0, "sum": str("s", "")}
				}
				card["choice"] = choice
			}
			cards = append(cards, card)
		}
		var tiles []any
		for k := r.IntN(3); k > 0; k-- {
			tiles = append(tiles, map[string]any{"id": str("w1", ""), "name": str("Cookrew", ""), "active": r.IntN(2) == 0,
				"agents": anyOf("1", -2), "waiting": 0, "working": 1, "done": 2, "presets": []any{"alma", 5}})
		}
		body := map[string]any{"cards": cards, "workspaces": tiles}
		if r.IntN(3) == 0 {
			body["platform"] = anyOf("darwin", "", "linux", 7)
		}
		b, _ := json.Marshal(body)
		raws = append(raws, string(b))
	}
	var qs []m17Q
	for _, raw := range raws {
		raw := raw
		qs = append(qs, m17Q{"parseRemoteCards", map[string]any{"body": json.RawMessage(raw)}, func() any { return parseRemoteCards(json.RawMessage(raw)) }})
	}
	runM17Oracle(t, qs)
}

func TestM17SendRefusal(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 9))
	statuses := []int{0, 200, 201, 299, 302, 400, 404, 500, 503}
	bodies := []string{"null", "{}", `{"ok":false}`, `{"ok":false,"reason":"moved"}`, `{"ok":false,"reason":"x"}`, `{"error":"boom"}`, `{"error":""}`, `{"ok":true}`, `"x"`, `{"error":"İ 🍳 中文"}`, `[1,2]`}
	var qs []m17Q
	for i := 0; i < 400; i++ {
		status := statuses[r.IntN(len(statuses))]
		body := []byte(bodies[r.IntN(len(bodies))])
		machine := []string{"Mac mini", "İpek’s Mac", "🍳"}[r.IntN(3)]
		qs = append(qs, m17Q{"sendRefusal", map[string]any{"answer": map[string]any{"status": status, "body": json.RawMessage(body)}, "machine": machine},
			func() any { return m17SendRefusal(status, body, machine) }})
	}
	runM17Oracle(t, qs)
}

func TestM17CardCalls(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 10))
	ids := []string{"a b", "/x", "中", "🍳", "abc", ""}
	words := []string{"hi", "  hi  ", "", "   ", "中\n"}
	var qs []m17Q
	for i := 0; i < 300; i++ {
		id := ids[r.IntN(len(ids))]
		wordsNow := words[r.IntN(len(words))]
		var choice *RemoteChoice
		if r.IntN(2) == 0 {
			cs := &RemoteChoice{ID: "c" + strconv.Itoa(i)}
			cs.Kind, cs.Question = "menu", "Q"
			cs.Options = []WaitOption{{Key: "1", Label: "Yes"}}
			if r.IntN(2) == 0 {
				cs.Options = append(cs.Options, WaitOption{Key: "2", Label: "Type", Role: "type"})
			}
			choice = cs
		}
		act := map[string]any{"kind": "row", "index": 0}
		qs = append(qs,
			m17Q{"replyCall", map[string]any{"card": map[string]any{"id": id, "choice": choice}, "words": wordsNow}, func() any { return m17ReplyCall(id, choice, wordsNow) }},
			m17Q{"stopCall", map[string]any{"card": map[string]any{"id": id}}, func() any { return m17StopCall(id) }},
			m17Q{"trustCall", map[string]any{"card": map[string]any{"id": id}}, func() any { return m17TrustCall(id) }},
			m17Q{"launchCheckRoute", map[string]any{"id": id}, func() any { return m17LaunchCheckRoute(id) }},
			m17Q{"answered", map[string]any{"status": []int{0, 200, 499, 500}[r.IntN(4)]}, func() any { return m17Answered([]int{0, 200, 499, 500}[0]) }},
		)
		// The last one's status is fixed by the closure above; ask it directly instead.
		qs = qs[:len(qs)-1]
		status := []int{0, 200, 499, 500}[r.IntN(4)]
		qs = append(qs, m17Q{"answered", map[string]any{"status": status}, func() any { return m17Answered(status) }})
		if choice != nil {
			qs = append(qs, m17Q{"menuCall", map[string]any{"card": map[string]any{"id": id}, "choice": choice, "act": act},
				func() any { return m17MenuCall(id, choice, act) }})
		}
	}
	runM17Oracle(t, qs)
}

func TestM17FoldArtifacts(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 11))
	types := []string{"note.created", "note.updated", "browser.created", "browser.navigated", "note.deleted", "browser.closed", "workspace.deleted", "agent.status", "turn"}
	actors := []string{"agent", "orch", "owner", ""}
	type ev = map[string]any
	newEvent := func() ev {
		return ev{"type": types[r.IntN(len(types))], "entityId": []string{"e1", "e2", "e3", "🍳"}[r.IntN(4)],
			"entityName": []string{"Page", "Note İ", ""}[r.IntN(3)], "workspaceId": []string{"w1", "w2"}[r.IntN(2)],
			"workspaceName": []string{"Cookrew", ""}[r.IntN(2)], "actor": actors[r.IntN(len(actors))],
			"timestamp": float64([]int{1, 2, 3, 4, 5, 60000, 120000}[r.IntN(7)])}
	}
	var qs []m17Q
	for i := 0; i < 400; i++ {
		state := map[string]any{"entries": map[string]any{}, "gone": map[string]any{}, "ready": r.IntN(2) == 0}
		// Start sometimes from a state that already holds things.
		if r.IntN(2) == 0 {
			state["entries"].(map[string]any)["e1"] = map[string]any{"id": "e1", "kind": "note", "title": "T", "workspaceId": "w1", "workspaceName": "W", "at": float64([]int{1, 3, 9}[r.IntN(3)])}
			state["gone"].(map[string]any)["e2"] = float64([]int{2, 4}[r.IntN(2)])
		}
		var events []any
		for k := r.IntN(9); k > 0; k-- {
			events = append(events, newEvent())
		}
		if events == nil {
			events = []any{}
		}
		q := map[string]any{"state": state, "events": events}
		qs = append(qs, m17Q{"foldArtifacts", q, func() any {
			s := &Store{}
			a := s.m17art()
			var in struct {
				Entries map[string]m17Artifact `json:"entries"`
				Gone    map[string]float64     `json:"gone"`
				Ready   bool                   `json:"ready"`
			}
			b, _ := json.Marshal(state)
			_ = json.Unmarshal(b, &in)
			a.entries, a.gone, a.ready = in.Entries, in.Gone, in.Ready
			if a.entries == nil {
				a.entries = map[string]m17Artifact{}
			}
			if a.gone == nil {
				a.gone = map[string]float64{}
			}
			var evs []m17LogEvent
			for _, e := range events {
				b, _ := json.Marshal(e)
				var le m17LogEvent
				_ = json.Unmarshal(b, &le)
				evs = append(evs, le)
			}
			s.m17Fold(evs)
			return map[string]any{"entries": a.entries, "gone": a.gone, "ready": a.ready}
		}})
	}
	runM17Oracle(t, qs)
}

func TestM17BarSeenAndInbox(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 12))
	book := func() map[string]any {
		seen := map[string]any{}
		for _, id := range []string{"e1", "e2", "🍳"} {
			if r.IntN(2) == 0 {
				seen[id] = float64([]int{1, 5, 90000}[r.IntN(3)])
			}
		}
		out := map[string]any{"seen": seen}
		if r.IntN(2) == 0 {
			out["cutoff"] = float64([]int{2, 10, 100}[r.IntN(3)])
		} else {
			out["cutoff"] = nil
		}
		return out
	}
	var qs []m17Q
	for i := 0; i < 400; i++ {
		bk := book()
		at := float64([]int{1, 3, 50, 120000}[r.IntN(4)])
		id := []string{"e1", "e2", "新"}[r.IntN(3)]
		qs = append(qs, m17Q{"markSeen", map[string]any{"book": bk, "id": id, "at": at}, func() any {
			var in struct {
				Seen   map[string]float64 `json:"seen"`
				Cutoff *float64           `json:"cutoff"`
			}
			b, _ := json.Marshal(bk)
			_ = json.Unmarshal(b, &in)
			s := &Store{}
			a := s.m17art()
			a.book = in.Seen
			if a.book == nil {
				a.book = map[string]float64{}
			}
			s.m17Seen(id, at)
			cut := in.Cutoff
			return map[string]any{"seen": a.book, "cutoff": cut}
		}})
		qs[len(qs)-1].q["_"] = nil
	}
	// withCutoff and the inbox need their own shapes.
	var qs2 []m17Q
	for i := 0; i < 300; i++ {
		cut := (*float64)(nil)
		if r.IntN(2) == 0 {
			v := float64([]int{1, 7, 90}[r.IntN(3)])
			cut = &v
		}
		seen := map[string]float64{}
		for _, id := range []string{"e1", "e2", "e3"} {
			if r.IntN(2) == 0 {
				seen[id] = float64([]int{0, 2, 8, 100}[r.IntN(4)])
			}
		}
		var entries []m17Artifact
		entriesJ := map[string]any{}
		for _, spec := range []struct{ id, ws string }{{"e1", "w1"}, {"e2", "w2"}, {"e3", "w1"}} {
			if r.IntN(2) == 0 {
				continue
			}
			at := float64([]int{1, 3, 9, 101}[r.IntN(4)])
			entries = append(entries, m17Artifact{ID: spec.id, Kind: "note", Title: "T", WorkspaceID: spec.ws, WorkspaceName: "W", At: at})
			entriesJ[spec.id] = map[string]any{"id": spec.id, "kind": "note", "title": "T", "workspaceId": spec.ws, "workspaceName": "W", "at": at}
		}
		workspaces := map[string]bool{}
		wsJ := []any{}
		for _, w := range []string{"w1", "w2", "w3"} {
			if r.IntN(2) == 0 {
				served := r.IntN(4) == 0
				workspaces[w] = !served
				wsJ = append(wsJ, map[string]any{"id": w, "name": "W " + w, "icon": nil, "served": served})
			}
		}
		here := []string{"w1", "w2", ""}[r.IntN(3)]
		seenJ := map[string]any{}
		for k, v := range seen {
			seenJ[k] = v
		}
		bkJ := map[string]any{"seen": seenJ, "cutoff": cut}
		if cut == nil {
			bkJ["cutoff"] = nil
		} else {
			bkJ["cutoff"] = *cut
		}
		entriesCopy, seenCopy, wsCopy, cutCopy, hereCopy := append([]m17Artifact{}, entries...), map[string]float64{}, workspaces, cut, here
		for k, v := range seen {
			seenCopy[k] = v
		}
		qs2 = append(qs2, m17Q{"artifactInbox", map[string]any{"entries": entriesJ, "book": bkJ, "workspaces": wsJ, "here": hereCopy}, func() any {
			out := m17InboxOf(entriesCopy, seenCopy, cutCopy, wsCopy, hereCopy)
			js := make([]any, 0, len(out))
			for _, e := range out {
				js = append(js, map[string]any{"id": e.ID, "kind": e.Kind, "title": e.Title, "workspaceId": e.WorkspaceID, "workspaceName": e.WorkspaceName, "at": e.At})
			}
			return js
		}})
	}
	runM17Oracle(t, append(qs2, m17Q{"withCutoff", map[string]any{"book": map[string]any{"seen": map[string]any{}, "cutoff": nil}, "at": 5.0}, func() any {
		return map[string]any{"seen": map[string]any{}, "cutoff": 5.0}
	}}))
}

func TestM17BarWords(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 13))
	var qs []m17Q
	for i := 0; i < 200; i++ {
		at := (*float64)(nil)
		var atJ any
		if r.IntN(4) > 0 {
			v := float64([]int{0, 1, 59999, 60000, 3599999, 3600000, 86400000 * 3}[r.IntN(7)])
			at = &v
			atJ = v
		}
		now := float64([]int{0, 30000, 60000, 7200000, 200000000}[r.IntN(5)])
		atCopy := at
		qs = append(qs, m17Q{"sinceWord", map[string]any{"at": atJ, "now": now}, func() any { return m17Since(atCopy, now) }})
		narrow := r.IntN(2) == 0
		qs = append(qs, m17Q{"groupSize", map[string]any{"narrow": narrow}, func() any {
			if narrow {
				return 3
			}
			return 5
		}})
		wsNames := []any{nil, map[string]any{"name": ""}, map[string]any{"name": "Cookrew"}, map[string]any{"name": "İpek 的工作区"}, map[string]any{"name": "x", "icon": "🍳"}, map[string]any{"name": "x", "icon": "  "}}
		ws := wsNames[r.IntN(len(wsNames))]
		qs = append(qs, m17Q{"badgeOf", map[string]any{"ws": ws}, func() any { return m17BadgeOf(ws) }})
		name := []string{"", "  ", "mac mini", "İpek", "🍳 Mac", "  m"}[r.IntN(6)]
		qs = append(qs, m17Q{"machineMark", map[string]any{"name": name}, func() any { return m17MachineMark(name) }})
		machines := []any{}
		var ms []Machine
		for k := r.IntN(4); k > 0; k-- {
			m := Machine{Local: r.IntN(3) == 0, Online: r.IntN(2) == 0}
			if r.IntN(2) == 0 {
				m.Snapshot = &FleetSnapshot{}
			}
			machines = append(machines, map[string]any{"local": m.Local, "online": m.Online, "detail": map[bool]string{true: "live", false: "listed"}[m.Snapshot != nil]})
			ms = append(ms, m)
		}
		qs = append(qs, m17Q{"blockedByTrust", map[string]any{"machines": machines}, func() any { return m17BlockedByTrust(ms) }})
		known, trusted, blocked := r.IntN(2) == 0, r.IntN(2) == 0, r.IntN(4)
		var state any
		if known {
			state = map[string]any{"trusted": trusted}
		}
		platform := []string{"darwin", "win32", "linux"}[r.IntN(3)]
		qs = append(qs, m17Q{"machineTrustLine", map[string]any{"state": state, "blocked": blocked, "platform": platform}, func() any {
			text, how, ok := m17TrustLine(known, trusted, blocked, platform)
			if !ok {
				return nil
			}
			return map[string]any{"kind": "button", "text": text, "how": how}
		}})
		face := rect{float64(r.IntN(1200)), float64(r.IntN(800)), 24, 24}
		cw, ch := float64(364), float64(342)
		vw, floor, ceiling := float64(400+r.IntN(1200)), float64(300+r.IntN(600)), float64(r.IntN(4))
		qs = append(qs, m17Q{"barCardSpot", map[string]any{"face": map[string]any{"left": face.X, "top": face.Y, "width": face.W, "height": face.H},
			"card": map[string]any{"width": cw, "height": ch}, "viewportWidth": vw, "floor": floor, "ceiling": ceiling}, func() any {
			left, top := m17BarSpot(face, cw, ch, vw, floor, ceiling)
			return map[string]any{"left": left, "top": top}
		}})
	}
	runM17Oracle(t, qs)
}

func TestM17AttachAndExternal(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 14))
	frag := []string{"a", "My File.png", "中 文.txt", "tab\there", "esc\x1b[31m", "x~y", "q'uote", "line\nbreak", "#hash", "100%", "İstanbul"}
	var paths []string
	for i := 0; i < 300; i++ {
		var parts []string
		for k := r.IntN(3); k >= 0; k-- {
			parts = append(parts, frag[r.IntN(len(frag))])
		}
		paths = append(paths, "/tmp/"+strings.Join(parts, "/"))
	}
	var qs []m17Q
	for _, p := range paths {
		p := p
		qs = append(qs, m17Q{"shellQuotePath", map[string]any{"path": p}, func() any { return shellQuotePath(p) }})
	}
	for i := 0; i < 200; i++ {
		a, b := r.IntN(len(paths)), r.IntN(len(paths))
		if a > b {
			a, b = b, a
		}
		set := paths[a : b+1]
		setCopy := append([]string{}, set...)
		qs = append(qs, m17Q{"buildAttachmentPaste", map[string]any{"paths": setCopy}, func() any { return m17BuildAttachmentPaste(setCopy) }})
	}
	qs = append(qs, m17Q{"buildAttachmentPaste", map[string]any{"paths": []string{}}, func() any { return m17BuildAttachmentPaste(nil) }})

	urls := []string{
		"https://example.com/a b?x=1#f", "http://Example.COM/A", "file:///tmp/x.html", "file:///tmp/x.pdf?a=1",
		"file:///tmp/x.exe", "file:///tmp/noext", "file:///tmp/a.PNG", "file:///tmp/%E4%B8%AD.html", "about:blank",
		"javascript:alert(1)", "data:text/html,hi", "", "not a url", "https://例え.jp/パス", "file:/tmp/x.md", "file:///tmp/x.html#frag",
		"https://user:pw@example.com/", "  https://example.com  ", "file:///tmp/x.yaml", "file:///tmp/x.tar.gz",
	}
	for _, u := range urls {
		u := u
		qs = append(qs, m17Q{"canonicalExternalUrl", map[string]any{"url": u}, func() any {
			if href := m17CanonicalExternalURL(u); href != "" {
				return href
			}
			return nil
		}})
		qs = append(qs, m17Q{"externalOpenMode", map[string]any{"bridge": true, "url": u}, func() any {
			if m17CanonicalExternalURL(u) != "" {
				return "bridge"
			}
			return "disabled"
		}})
	}
	runM17Oracle(t, qs)
}

func TestM17NewerBuildSeen(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 15))
	builds := []string{"", "abcdef012345", "abcdef012346", "ABCDEF012345", "abcdef01234", "abcdef0123456", "0123456789ab",
		"gggggggggggg", "abcdef01234z", "0123456789abcdef", "000000000000"}
	var qs []m17Q
	for i := 0; i < 200; i++ {
		// The page hands its build over only when it is one (browserVersionWatch).
		own := m17OwnBuildOf(builds[r.IntN(len(builds))])
		served := builds[r.IntN(len(builds))]
		qs = append(qs, m17Q{"newerCheck", map[string]any{"own": own, "served": served}, func() any {
			return map[string]any{"newer": m17NewerSeen(own, served), "updating": false}
		}})
	}
	runM17Oracle(t, qs)
}

// The line's words are the renderer's (NewerBuild.tsx), word for word.
func TestM17NewerCopy(t *testing.T) {
	b, err := os.ReadFile("../../src/renderer/src/console/NewerBuild.tsx")
	if err != nil {
		t.Skip("renderer not here")
	}
	src := string(b)
	for _, want := range []string{"A newer console is ready.", "Updating…", "Update"} {
		if !strings.Contains(src, want) {
			t.Fatalf("NewerBuild.tsx lacks %q", want)
		}
	}
	if text, button, ok := m17NewerWords(true, false); !ok || text != "A newer console is ready." || button != "Update" {
		t.Fatalf("words %q %q %v", text, button, ok)
	}
	if text, button, ok := m17NewerWords(true, true); !ok || text != "Updating…" || button != "" {
		t.Fatalf("updating %q %q %v", text, button, ok)
	}
	if _, _, ok := m17NewerWords(false, false); ok {
		t.Fatal("a page with nothing newer shows a line")
	}
}

func TestM17PushRules(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 16))
	uas := []string{
		"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
		"Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120 Mobile/15E148 Safari/604.1",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0 Safari/537.36",
		"Mozilla/5.0 (X11; Linux x86_64; rv:129.0) Gecko/20100101 Firefox/129.0",
		"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/131.0 Safari/537.36",
		"Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
		"", "curl/8.4.0", strings.Repeat("Macintosh ", 10),
	}
	var qs []m17Q
	for i := 0; i < 400; i++ {
		env := map[string]any{"notification": r.IntN(2) == 0, "serviceWorker": r.IntN(2) == 0, "pushManager": r.IntN(2) == 0,
			"ios": r.IntN(2) == 0, "standalone": r.IntN(2) == 0}
		qs = append(qs, m17Q{"pushSupport", map[string]any{"env": env}, func() any {
			return m17PushSupport(env["notification"].(bool), env["serviceWorker"].(bool), env["pushManager"].(bool), env["ios"].(bool), env["standalone"].(bool))
		}})
		ua := uas[r.IntN(len(uas))]
		points := []int{0, 1, 2, 5}[r.IntN(4)]
		qs = append(qs,
			m17Q{"isIos", map[string]any{"ua": ua, "points": points}, func() any { return m17IsIOS(ua, points) }},
			m17Q{"pushLabel", map[string]any{"ua": ua, "points": points}, func() any { return m17PushLabel(ua, points) }},
		)
	}
	// The registry's key: 87 base64url characters, 65 bytes, an uncompressed point.
	keys := []string{"", "abc", strings.Repeat("A", 86), strings.Repeat("A", 87), strings.Repeat("B", 87), strings.Repeat("-", 87),
		"BA" + strings.Repeat("A", 85), "B" + strings.Repeat("A", 86), strings.Repeat("A", 86) + "!", strings.Repeat("Z", 87)}
	var raw [65]byte
	raw[0] = 0x04
	keys = append(keys, base64.RawURLEncoding.EncodeToString(raw[:]))
	raw[0] = 0x05
	keys = append(keys, base64.RawURLEncoding.EncodeToString(raw[:]))
	for _, k := range keys {
		k := k
		qs = append(qs, m17Q{"keyBytes", map[string]any{"key": k}, func() any {
			b := m17KeyBytes(k)
			if b == nil {
				return nil
			}
			// A Uint8Array, as JSON writes one.
			out := map[string]int{}
			for at, one := range b {
				out[strconv.Itoa(at)] = int(one)
			}
			return out
		}})
	}
	// The menu's words, for every state.
	for _, status := range []string{"checking", "hidden", "unsupported", "home-screen", "blocked", "off", "on", "busy"} {
		for _, line := range []string{"", "the registry said so"} {
			line := line
			var given any
			if line != "" {
				given = line
			}
			qs = append(qs, m17Q{"pushWords", map[string]any{"state": map[string]any{"status": status, "line": given}}, func() any {
				var ptr *string
				if line != "" {
					ptr = &line
				}
				action, button, says, ok := m17PushWords(status, ptr)
				if !ok {
					return nil
				}
				out := map[string]any{"says": nil, "action": nil, "button": nil}
				if says != nil {
					out["says"] = *says
				}
				if action != "" {
					out["action"] = action
				}
				if button != "" {
					out["button"] = button
				}
				return out
			}})
		}
	}
	// A row's line: its name, whether it is this browser, and since when.
	for i := 0; i < 100; i++ {
		row := map[string]any{"id": "r1", "label": []string{"", "iPhone · Safari", "Mac · Chrome", "🍳 浏览器"}[r.IntN(4)],
			"here": r.IntN(2) == 0, "createdAt": float64([]int64{0, 1700000000000, 1764532800000, 860000000000}[r.IntN(4)])}
		qs = append(qs, m17Q{"pushRowLine", map[string]any{"row": row}, func() any {
			return m17PushRowLine(m17PushRow{ID: "r1", Label: row["label"].(string), Here: row["here"].(bool), CreatedAt: row["createdAt"].(float64)})
		}})
	}
	runM17Oracle(t, qs)
}

func TestM17RemoteHitlLabels(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 17))
	names := []string{"Builder", "İpek 🍳", "", "  ", "Triage"}
	places := []string{"Nightly Builds", "", "工作区", "Docs"}
	machines := []string{"Build Server", "", "mac mini"}
	ids := []string{"nb-builder", "a_b", "中文", "x y", ""}
	var qs []m17Q
	for i := 0; i < 300; i++ {
		name, ws, machine, id := names[r.IntN(len(names))], places[r.IntN(len(places))], machines[r.IntN(len(machines))], ids[r.IntN(len(ids))]
		why := []string{"waiting", "reply"}[r.IntN(2)]
		kind := []string{"browser", "note"}[r.IntN(2)]
		qs = append(qs,
			m17Q{"remoteAgentLabel", map[string]any{"entry": map[string]any{"name": name, "why": why, "workspaceName": ws, "machineName": machine}}, func() any {
				return m17RemoteAgentLabel(m17RemoteAgent{Name: name, Why: why, m17RemotePlace: m17RemotePlace{WorkspaceName: ws, MachineName: machine}})
			}},
			m17Q{"remoteItemLabel", map[string]any{"entry": map[string]any{"title": name, "kind": kind, "workspaceName": ws, "machineName": machine}}, func() any {
				return m17RemoteItemLabel(m17RemoteItem{Title: name, Kind: kind, m17RemotePlace: m17RemotePlace{WorkspaceName: ws, MachineName: machine}})
			}},
			m17Q{"remoteKey", map[string]any{"machine": machine, "id": id}, func() any { return m17RemoteFaceKey(machine, id) }},
		)
	}
	// The one order across machines: waiting first, then newest.
	for i := 0; i < 100; i++ {
		entries := []any{}
		var list []m17RemoteAgent
		for k := r.IntN(6); k > 0; k-- {
			key := string(rune('a' + r.IntN(6)))
			why := []string{"waiting", "reply"}[r.IntN(2)]
			at := float64(r.IntN(5))
			entries = append(entries, map[string]any{"key": key, "why": why, "at": at})
			list = append(list, m17RemoteAgent{AgentID: key, Why: why, At: at})
		}
		qs = append(qs, m17Q{"oneOrder", map[string]any{"entries": entries}, func() any {
			out := m17OneOrder(append([]m17RemoteAgent{}, list...))
			keys := make([]string, 0, len(out))
			for _, e := range out {
				keys = append(keys, e.AgentID)
			}
			return keys
		}})
	}
	runM17Oracle(t, qs)
}

func TestM17SetupScreenFit(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 18))
	var qs []m17Q
	for i := 0; i < 600; i++ {
		sw := float64([]int{0, 1, 40, 80, 100, 132, 200}[r.IntN(7)])
		sh := float64([]int{0, 1, 24, 30, 40, 60}[r.IntN(6)])
		bw := float64([]int{0, 100, 320, 520, 800, 1180}[r.IntN(6)])
		bh := float64([]int{0, 60, 120, 200, 400}[r.IntN(5)])
		current := float64([]int{6, 8, 10, 11, 12, 14}[r.IntN(6)])
		base := float64([]int{10, 12, 14}[r.IntN(3)])
		whole := r.IntN(2) == 0
		in := map[string]any{"screen": map[string]any{"width": sw, "height": sh}, "box": map[string]any{"width": bw, "height": bh},
			"current": current, "base": base, "whole": whole}
		qs = append(qs,
			m17Q{"fitFontSize", map[string]any{"input": in}, func() any { return m17FitFontSize(sw, sh, bw, bh, current, base, whole) }},
			m17Q{"shrunkFontSize", map[string]any{"input": in}, func() any { return m17ShrunkFontSize(sw, sh, bw, bh, current, base, whole) }},
		)
		row := float64(r.IntN(80))
		rows := float64([]int{0, 1, 24, 40, 60}[r.IntN(5)])
		height := float64([]int{0, 120, 240, 480, 720}[r.IntN(5)])
		box := float64([]int{0, 120, 200, 400}[r.IntN(4)])
		pad := float64([]int{0, 8, 12}[r.IntN(3)])
		qs = append(qs, m17Q{"cursorScrollTop", map[string]any{"input": map[string]any{"cursorRow": row, "rows": rows, "screenHeight": height, "boxHeight": box, "padding": pad}},
			func() any { return m17CursorScrollTop(row, rows, height, box, pad) }})
	}
	runM17Oracle(t, qs)
}

func TestM17LinkChecks(t *testing.T) {
	r := rand.New(rand.NewPCG(17, 19))
	bits := []string{"a", "b", " ", "İ", "中", "🍳", "ab", "123456", "1234567", "a much longer passphrase"}
	var qs []m17Q
	for i := 0; i < 400; i++ {
		next, confirm := "", ""
		for k := r.IntN(4); k > 0; k-- {
			next += bits[r.IntN(len(bits))]
		}
		confirm = next
		if r.IntN(4) == 0 {
			confirm = next + bits[r.IntN(len(bits))]
		}
		qs = append(qs,
			m17Q{"passcodeView", map[string]any{"next": next, "confirm": confirm}, func() any {
				return m17PasscodeCanGo(next, confirm)
			}},
			m17Q{"firstPasswordView", map[string]any{"next": next, "confirm": confirm}, func() any {
				return m17FirstPasswordCanGo(next, confirm)
			}},
		)
	}
	qs = append(qs, m17Q{"providerLabel", map[string]any{}, func() any { return m17ProviderLabel }})
	runM17Oracle(t, qs)
}
