package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

// The remote desk against the renderer's own (parity/oracle/use.mjs): every
// pure function on random inputs, and every view's text against its markup.

func askUseOracle(t *testing.T, calls []oracleCall) []json.RawMessage {
	t.Helper()
	var in bytes.Buffer
	for _, c := range calls {
		line, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/use.mjs")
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

// canon is a JSON value with its nulls dropped: an absent field and a null one say the same.
func canon(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, e := range x {
			if e != nil {
				out[k] = canon(e)
			}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = canon(e)
		}
		return out
	}
	return v
}

func canonOf(t *testing.T, v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	json.Unmarshal(b, &out)
	return canon(out)
}

var useWords = []string{"", "a", "Mac", "the Mac is here", "MAC address", "İstanbul", "中文窗口", "😀 emoji", "Straße", "ﬁle", "Macintosh Mac.", "iTerm",
	strings.Repeat("x", 64), strings.Repeat("x", 65), strings.Repeat("😀", 32), strings.Repeat("😀", 33), strings.Repeat("中", 120), strings.Repeat("中", 121), "ǆ", "ŉ"}

type useGen struct{ r *rand.Rand }

func (g useGen) word() string       { return useWords[g.r.Intn(len(useWords))] }
func (g useGen) pick(xs ...any) any { return xs[g.r.Intn(len(xs))] }
func (g useGen) maybe(v any) any {
	if g.r.Intn(3) == 0 {
		return nil
	}
	return v
}

func (g useGen) state() map[string]any {
	ids := append([]string{}, remoteStateIDs...)
	return map[string]any{
		"id":       g.pick(anys(ids)...),
		"platform": g.pick("darwin", "darwin", "linux", "win32"),
		"build": map[string]any{"settingsName": g.word(), "startedFrom": g.maybe(g.word()), "sourceBuild": g.r.Intn(2) == 0,
			"restart": g.pick("self", "by-hand"), "agents": g.pick("keep", "keep-not-served", "stop")},
		"then":       g.maybe(g.pick(anys(ids)...)),
		"detail":     g.maybe(g.word()),
		"lastSeenAt": g.maybe(float64(1_000_000_000 + g.r.Intn(400_000_000))),
		"until":      g.maybe(float64(1_000_000_000 + g.r.Intn(4_000_000))),
		"waiting":    g.r.Intn(3) == 0,
	}
}

// wild is a state off the wire: sometimes not one at all.
func (g useGen) wild() any {
	s := g.state()
	switch g.r.Intn(8) {
	case 0:
		s["id"] = "asleep"
	case 1:
		// A platform nothing shares a screen from (a PC under the MyGo app does: win32).
		s["platform"] = g.pick("freebsd", "android")
	case 2:
		s["build"].(map[string]any)["restart"] = "never"
	case 3:
		s["build"] = nil
	case 4:
		return g.pick(nil, "locked", 3.0, []any{})
	case 5:
		s["then"] = "nope"
	}
	return s
}

func (g useGen) control() map[string]any {
	return map[string]any{"switchOn": g.r.Intn(3) > 0, "until": g.maybe(float64(1_000_000_000 + g.r.Intn(2_000_000))),
		"heldBy": g.maybe(g.word()), "awake": g.r.Intn(2) == 0, "machine": g.pick("darwin", "linux", "win32", "freebsd")}
}

func (g useGen) status() map[string]any {
	st := map[string]any{"state": g.pick("connecting", "live", "offline", "resting"), "use": g.pick("computer", "computer", "phone", "hardware"),
		"message": g.maybe(g.word()), "input": g.r.Intn(2) == 0}
	if g.r.Intn(3) == 0 {
		st["gone"] = "window"
	}
	if g.r.Intn(3) == 0 {
		st["remote"] = g.state()
	}
	if g.r.Intn(2) == 0 {
		st["control"] = g.control()
	}
	return st
}

func (g useGen) source(i int) map[string]any {
	return map[string]any{"id": fmt.Sprintf("window:%d", i+1), "kind": g.pick("window", "screen"), "title": g.word(), "app": g.maybe(g.word()),
		"thumb": g.maybe("data:image/png;base64,AA"), "icon": g.maybe("data:image/png;base64,AA"), "width": 800.0, "height": 600.0}
}

func (g useGen) list() map[string]any {
	n, m := g.r.Intn(3), g.r.Intn(3)
	ws, ss := []any{}, []any{}
	for i := 0; i < n; i++ {
		ws = append(ws, g.source(i))
	}
	for i := 0; i < m; i++ {
		ss = append(ss, g.source(10+i))
	}
	l := map[string]any{"state": g.pick("ready", "ready", "unavailable"), "windows": ws, "screens": ss, "message": g.maybe(g.word()), "remote": nil, "windowsNote": g.maybe(g.word())}
	if g.r.Intn(4) == 0 {
		st := g.state()
		st["lastSeenAt"] = nil
		l["remote"] = st
	}
	return l
}

func anys(xs []string) []any {
	out := make([]any, len(xs))
	for i, x := range xs {
		out[i] = x
	}
	return out
}

func decode(raw json.RawMessage) any {
	var v any
	json.Unmarshal(raw, &v)
	return v
}

func TestUseLogicMatchesRenderer(t *testing.T) {
	g := useGen{rand.New(rand.NewSource(6))}
	type check struct {
		call oracleCall
		ours func() any
	}
	var checks []check
	add := func(fn string, ours func() any, args ...any) {
		checks = append(checks, check{oracleCall{Fn: fn, Args: args}, ours})
	}
	now := 1_000_200_000.0
	for i := 0; i < 400; i++ {
		raw, w := g.wild(), g.pick("here", "away").(string)
		reach := g.pick("ready", "unpaired").(string)
		st := parseRemoteState(raw)
		add("parseRemoteState", func() any { return st }, raw)
		if st != nil {
			sentence, platform := g.word()+" Mac MAC", g.pick("darwin", "linux", "win32").(string)
			add("remoteView", func() any { return remoteView(st, w, now, reach) }, st, w, now, reach)
			add("restartConfirm", func() any { return restartConfirm(st.Build, w) }, st.Build, w)
			add("machineCopy", func() any { return machineCopy(sentence, platform) }, sentence, platform)
		}
		c := g.control()
		add("parseCardControl", func() any { return parseCardControl(c) }, c)
		stRaw := g.status()
		us := parseUseStatus(stRaw)
		lost, at := g.r.Intn(2) == 0, g.maybe(now-float64(g.r.Intn(9_000_000)))
		var atp *float64
		if at != nil {
			f := at.(float64)
			atp = &f
		}
		rec := g.r.Intn(4) == 0
		add("parseStatus", func() any { return us }, stRaw)
		add("coverState", func() any { return coverState(us, lost, atp) }, stRaw, lost, at)
		add("deviceLine", func() any {
			text, tone := deviceLine(us, rec)
			if tone == "" {
				return nil
			}
			return map[string]any{"text": text, "tone": tone}
		}, stRaw, rec)
		add("remoteBarControl", func() any { return remoteBarControl(us) }, stRaw)
		add("goneOffered", func() any { return goneOffered(us) }, stRaw)
		agoAt := now - float64(g.r.Intn(400_000_000))
		add("lastSeenWords", func() any { return lastSeenWords(&agoAt, now) }, agoAt, now)
		hv := map[string]any{"rows": []any{}, "awake": g.r.Intn(2) == 0}
		var rows []remoteSessionRow
		for j := 0; j < g.r.Intn(4); j++ {
			row := remoteSessionRow{Key: fmt.Sprint(j), Who: g.word(), Card: "c", CardName: g.word(), Mode: g.pick("watching", "controlling").(string), Since: 1}
			rows = append(rows, row)
			hv["rows"] = append(hv["rows"].([]any), row)
		}
		awake, hp := hv["awake"].(bool), g.pick("darwin", "linux", "win32").(string)
		add("hostWords", func() any { return hostWords(remoteHostView{Rows: rows, Awake: awake}, hp) }, hv, hp)
		list := g.list()
		parsed := parseSourceList(list)
		tab := g.pick("windows", "screens", "phone").(string)
		load := sourceLoad{Status: "ready", List: parsed}
		loadRaw := map[string]any{"status": "ready", "list": list}
		switch g.r.Intn(5) {
		case 0:
			load, loadRaw = sourceLoad{Status: "loading"}, map[string]any{"status": "loading"}
		case 1:
			load, loadRaw = sourceLoad{Status: "failed", Error: "nope 中"}, map[string]any{"status": "failed", "error": "nope 中"}
		}
		add("sheetBody", func() any { return sheetBody(load, tab) }, loadRaw, tab)
		add("firstTab", func() any { return firstTab(parsed) }, list)
		rd := g.r.Intn(2) == 0
		add("autoUnlock", func() any { return autoUnlock(load, rd, w, reach) }, loadRaw, rd, w, reach)
		vw, vh, fw, fh := float64(g.r.Intn(900)), float64(g.r.Intn(900)), float64(g.r.Intn(3000)), float64(g.r.Intn(3000))
		bar := float64(g.r.Intn(80))
		var barArg any = bar
		if g.r.Intn(4) == 0 {
			bar, barArg = -1, nil
		}
		layout := remoteLayout(vw, vh, fw, fh, bar)
		add("remoteLayout", func() any { return layout }, map[string]any{"w": vw, "h": vh}, map[string]any{"w": fw, "h": fh}, barArg)
		pic := fitContain(fw, fh, layout.Area.Width, layout.Area.Height)
		pic.Top += layout.Area.Top
		px, py := float64(g.r.Intn(900)), float64(g.r.Intn(900))
		add("hitArea", func() any { return hitArea(layout, pic, px, py) }, layout, pic, map[string]any{"x": px, "y": py})
		add("fitContain", func() any { return fitContain(fw, fh, vw, vh) }, fw, fh, vw, vh)
		id := g.word() + fmt.Sprint(i)
		add("hueOf", func() any { return hueOf(id) }, id)
	}
	for _, p := range []any{"darwin", "linux", "win32", nil} {
		plat, _ := p.(string)
		add("switchWords", func() any { l, m := switchWords(plat); return map[string]any{"label": l, "means": m} }, p)
	}
	for _, told := range []bool{true, false} {
		add("afterForget", func() any {
			if s := afterForget(told); s != "" {
				return s
			}
			return nil
		}, told)
	}
	calls := make([]oracleCall, len(checks))
	for i, c := range checks {
		calls[i] = c.call
	}
	answers := askUseOracle(t, calls)
	bad := 0
	for i, c := range checks {
		want, got := canon(decode(answers[i])), canonOf(t, c.ours())
		if !reflect.DeepEqual(want, got) {
			bad++
			if bad <= 8 {
				a, _ := json.Marshal(c.call.Args)
				t.Errorf("%s(%s)\n renderer: %s\n ours:     %s", c.call.Fn, a, answers[i], mustJSON(got))
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d differ", bad, len(checks))
	}
	t.Logf("%d cases agree", len(checks))
}
