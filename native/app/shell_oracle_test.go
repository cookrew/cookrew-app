package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os/exec"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The shell's words and numbers against the renderer's own
// (parity/oracle/shell.mjs): event-log, the update/usage/relay rows, the door
// and old-login sentences, the device label, the wall's view-model.

func askShellOracle(t *testing.T, calls []oracleCall) []json.RawMessage {
	t.Helper()
	var in bytes.Buffer
	for _, c := range calls {
		line, err := json.Marshal(c)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/shell.mjs")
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

// Words with the cases that trip ports: a dotted capital I, CJK, emoji, joiners, a .LOCAL.
var shellWords = []string{"", "a", "Release Room", "İstanbul", "发布室", "🚀 launch", "👩‍💻", "Ünïcødé", "x.local", "Mac.LOCAL", "studio.local.local",
	"İ.local", "名前.local", "a b  c", "secret note:abc", "s", "box", "batch", "dish", "quiz", "  ", "\t", "é\u0301", "ẞ"}

func pickWord(r *rand.Rand) string {
	if r.Intn(4) == 0 {
		return shellWords[r.Intn(len(shellWords))] + shellWords[r.Intn(len(shellWords))]
	}
	return shellWords[r.Intn(len(shellWords))]
}

func TestShellMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewSource(16))
	types := []string{"nope", "x.forked", "workspace.switched", "a.created", "b.removed", "c.moved", "secret.read", "secret.sealed", "", "terminal.keys-lost"}
	for typ := range eventMetas {
		types = append(types, typ)
	}
	var calls []oracleCall
	type check func(json.RawMessage) (string, bool)
	var checks []check
	add := func(fn string, ours any, args ...any) {
		calls = append(calls, oracleCall{Fn: fn, Args: args})
		want, _ := json.Marshal(ours)
		checks = append(checks, func(got json.RawMessage) (string, bool) {
			var a, b any
			json.Unmarshal(got, &a)
			json.Unmarshal(want, &b)
			return fmt.Sprintf("%s%v\n ours   %s\n theirs %s", fn, args, want, got), reflect.DeepEqual(a, b)
		})
	}
	// The table itself.
	add("metaTable", eventMetas)
	for i := 0; i < 1200; i++ {
		typ := types[r.Intn(len(types))]
		word := pickWord(r)
		add("eventMeta", eventMeta(typ), typ)
		var det *string
		if r.Intn(3) > 0 {
			d := word
			if r.Intn(2) == 0 {
				d += " note:" + pickWord(r) + "x"
			}
			det = &d
		}
		add("eventDetail", eventDetail(typ, det), map[string]any{"type": typ, "details": det})
		n := r.Intn(30)
		add("groupedLine", groupedLine(typ, n), typ, n)
		var kind any
		if k := kindFor(typ); k != "" {
			kind = k
		}
		add("kindFor", kind, typ)
		// A few live toasts and an event of one of their types.
		var toasts []*eventToast
		var js []map[string]any
		for j := r.Intn(5); j > 0; j-- {
			t := &eventToast{typ: types[r.Intn(4)], workspaceID: []string{"a", "b", "İ"}[r.Intn(3)], lastAt: int64(r.Intn(5000)), leaving: r.Intn(4) == 0}
			toasts = append(toasts, t)
			js = append(js, map[string]any{"type": t.typ, "workspaceId": t.workspaceID, "lastAt": t.lastAt, "leaving": t.leaving})
		}
		et, ews, now := types[r.Intn(4)], []string{"a", "b", "İ"}[r.Intn(3)], int64(r.Intn(7000))
		if js == nil {
			js = []map[string]any{}
		}
		add("coalesceIndex", coalesceIndex(toasts, et, ews, now), js, map[string]any{"type": et, "workspaceId": ews}, now)
		// The device.
		var name *string
		if r.Intn(6) > 0 {
			name = &word
		}
		add("deviceLabel", deviceLabel(name), name)
	}
	// Door sentences.
	for i := 0; i < 600; i++ {
		a, b := pickWord(r), pickWord(r)
		add("doorMoved", doorMovedSentence(a, b), a, b)
	}
	// Update statuses, as the bridge might send them, and the rows they draw.
	versions := []any{"1.2.3", "10.0.0", "1.2", "v1.2.3", 3, nil, "1.2.3-beta", "٣.٤.٥"}
	urls := []any{"https://github.com/cookrew/cookrew-app/releases/tag/v1", "https://evil.example/", nil, 7}
	for i := 0; i < 800; i++ {
		raw := map[string]any{}
		if r.Intn(8) > 0 {
			raw["on"] = r.Intn(2) == 0
		} else if r.Intn(2) == 0 {
			raw["on"] = "yes"
		}
		if r.Intn(2) == 0 {
			raw["auto"] = []any{true, false, "true", 1}[r.Intn(4)]
		}
		if r.Intn(3) > 0 {
			raw["install"] = []any{"page", "downloading", "ready", "other", nil}[r.Intn(5)]
		}
		if r.Intn(3) > 0 {
			raw["available"] = map[string]any{"version": versions[r.Intn(len(versions))], "url": urls[r.Intn(len(urls))]}
		}
		b, _ := json.Marshal(raw)
		st := parseUpdateStatus(b)
		add("parseUpdateStatus", st, raw)
		if st != nil {
			rows, _ := updateRows(*st)
			add("updateRows", rowsAsMarkup(rows), st)
		}
	}
	for _, on := range []bool{false, true} {
		for _, locked := range []bool{false, true} {
			add("telemetryRow", rowsAsMarkup([]moreRow{telemetryRow(on, locked)}), map[string]bool{"on": on, "locked": locked})
		}
		add("sealedRow", rowsAsMarkup([]moreRow{sealedRow(on)}), on)
	}
	add("notes", map[string]string{"telemetry": telemetryRowNote, "update": updateRowNote, "auto": updateAutoNote, "sealed": sealedOnlyNote})
	add("switchWords", map[string]string{"label": switchLabel, "means": switchMeans}, "darwin")
	lights := [][]string{}
	for _, l := range foldLights {
		lights = append(lights, []string{l, foldLightNames[l]})
	}
	add("foldLights", lights)
	for _, id := range []string{"ink", "broadsheet", "phosphor", "neon", "blueprint", "sakura", "shanshui", "celadon", "dunhuang", "dusk", "aurora", "obsidian", "glass", "poi", "riso", "root", "nope", ""} {
		add("skinName", skinName(id), id)
	}
	// The old-login sentence, in this machine's zone.
	for i := 0; i < 300; i++ {
		f := func() *float64 {
			if r.Intn(6) == 0 {
				return nil
			}
			v := float64(1_700_000_000_000 + r.Int63n(200_000_000_000))
			return &v
		}
		pid := f()
		if pid != nil {
			*pid = float64(r.Intn(99999))
		}
		started, login := f(), f()
		stale := r.Intn(5) > 0
		var said any
		if s := oldLoginSentence(stale, pid, started, login); s != "" {
			said = s
		}
		add("oldLogin", said, map[string]any{"stale": stale, "serverPid": pid, "serverStartedAt": started, "loginAt": login})
	}
	// The wall.
	for i := 0; i < 1500; i++ {
		width := float64(200 + r.Intn(1400))
		if r.Intn(5) == 0 {
			width = float64(r.Intn(520)) + 0.5
		}
		var height *float64
		if r.Intn(3) > 0 {
			h := float64(100 + r.Intn(1400))
			height = &h
		}
		tier := tierFor(width, height)
		add("tierFor", map[string]any{"stepA": tier.StepA, "stepB": tier.StepB, "depth": tier.Depth, "depthB": tier.DepthB,
			"screen": map[string]float64{"width": tier.ScreenW, "height": tier.ScreenH}, "perspective": tier.Perspective}, width, height)
		n := r.Intn(9)
		var faces []wallFace
		ids := []string{"a", "b", "c", "İ", "发", "🚀", "a", "__new__"}
		for j := 0; j < n; j++ {
			faces = append(faces, wallFace{ID: ids[r.Intn(len(ids))], Name: pickWord(r), Icon: pickWord(r), Dir: pickWord(r)})
		}
		var recent []string
		for j := r.Intn(5); j > 0; j-- {
			recent = append(recent, ids[r.Intn(len(ids))])
		}
		jsFaces := []map[string]string{}
		for _, f := range faces {
			jsFaces = append(jsFaces, map[string]string{"id": f.ID, "name": f.Name, "icon": f.Icon, "dir": f.Dir})
		}
		if recent == nil {
			recent = []string{}
		}
		order := []string{}
		for _, f := range mruOrder(faces, recent) {
			order = append(order, f.ID)
		}
		add("mruOrder", order, jsFaces, recent)
		add("openingPick", openingPick(n), n)
		pick, by := r.Intn(20)-5, r.Intn(7)-3
		add("stepPick", stepPick(pick, n, by), pick, n, by)
		now := float64(1_800_000_000_000)
		shots := map[string]*float64{}
		jsShots := map[string]any{}
		for _, id := range ids {
			if r.Intn(2) == 0 {
				at := now - float64(r.Int63n(int64(40*86_400_000)))
				shots[id] = &at
				jsShots[id] = map[string]any{"src": "data:x", "at": at}
			}
		}
		at := shots["a"]
		var age any
		if a := shotAge(at, now); a != "" {
			age = a
		}
		add("shotAge", age, at, now)
		activeID := ids[r.Intn(len(ids))]
		v := wallView(withNewScreen(faces), recent, activeID, pick, width, height, shots, now)
		screens := [][]any{}
		for _, sc := range v.Screens {
			kind := "workspace"
			if sc.New {
				kind = "new"
			}
			var age any
			if sc.Age != "" {
				age = sc.Age
			}
			screens = append(screens, []any{sc.ID, kind, age, sc.Distance, sc.transformCSS(), sc.ZIndex, sc.Opacity, sc.Shade, sc.Mirror, sc.Picked, sc.Live})
		}
		var picked any
		if v.Picked >= 0 {
			picked = v.Screens[v.Picked].ID
		}
		add("wallView", map[string]any{"tier": map[string]any{"stepA": v.Tier.StepA, "stepB": v.Tier.StepB, "depth": v.Tier.Depth, "depthB": v.Tier.DepthB,
			"screen": map[string]float64{"width": v.Tier.ScreenW, "height": v.Tier.ScreenH}, "perspective": v.Tier.Perspective}, "picked": picked, "screens": screens},
			map[string]any{"workspaces": jsFaces, "recent": recent, "activeId": activeID, "pick": pick, "width": width, "height": height, "shots": jsShots, "now": now})
		fl, ft, fw, fh := float64(r.Intn(900)), float64(r.Intn(900)), float64(r.Intn(900)), float64(r.Intn(900))
		tl, tt, tw, th := float64(r.Intn(900)), float64(r.Intn(900)), float64(r.Intn(900)), float64(r.Intn(900))
		dx, dy, scale := flipOnto(fl, ft, fw, fh, tl, tt, tw, th)
		add("flipOnto", fmt.Sprintf("translate(%spx, %spx) scale(%s)", jsNumber(dx), jsNumber(dy), jsNumber(scale)),
			map[string]float64{"left": fl, "top": ft, "width": fw, "height": fh}, map[string]float64{"left": tl, "top": tt, "width": tw, "height": th})
	}
	answers := askShellOracle(t, calls)
	failed := 0
	for i, got := range answers {
		if what, ok := checks[i](got); !ok {
			failed++
			if failed <= 12 {
				t.Errorf("%s", what)
			}
		}
	}
	t.Logf("%d calls, %d differ (zone %s)", len(calls), failed, time.Local)
}

// rowsAsMarkup is a row as shell.mjs reads it out of the component's markup.
func rowsAsMarkup(rows []moreRow) []map[string]any {
	out := []map[string]any{}
	for _, r := range rows {
		cls := "cr-more-item"
		if r.tall {
			cls += " tall"
		}
		if r.on {
			cls += " on"
		}
		out = append(out, map[string]any{"cls": cls, "disabled": !r.enabled, "label": r.label, "note": r.note})
	}
	return out
}

var _ = math.Abs
var _ = strings.ToUpper
