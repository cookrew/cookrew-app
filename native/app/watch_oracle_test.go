package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand"
	"os/exec"
	"reflect"
	"testing"
)

// M13's logic and sheet words against the renderer's own (parity/oracle/watch.mjs),
// on random input that leans on İ, CJK, emoji, NBSP and lone surrogates.

type watchCase struct {
	call   oracleCall
	ours   any
	throws bool
}

func checkWatchOracle(t *testing.T, cases []watchCase) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	var in bytes.Buffer
	for _, c := range cases {
		line, err := json.Marshal(c.call)
		if err != nil {
			t.Fatal(err)
		}
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/watch.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	type answer struct {
		Out    json.RawMessage `json:"out"`
		Throws *string         `json:"throws"`
	}
	var answers []answer
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	for sc.Scan() {
		var a answer
		if err := json.Unmarshal(sc.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		answers = append(answers, a)
	}
	if len(answers) != len(cases) {
		t.Fatalf("oracle answered %d of %d", len(answers), len(cases))
	}
	bad := 0
	for i, c := range cases {
		a := answers[i]
		if c.throws || a.Throws != nil {
			if c.throws != (a.Throws != nil) {
				t.Errorf("%s%s: ours throws=%v, oracle %s", c.call.Fn, jsonOf(c.call.Args), c.throws, jsonOf(a.Throws))
				bad++
			}
			continue
		}
		want := reflect.New(reflect.TypeOf(c.ours))
		if err := json.Unmarshal(a.Out, want.Interface()); err != nil {
			t.Errorf("%s: decode %s: %v", c.call.Fn, a.Out, err)
			bad++
			continue
		}
		if !reflect.DeepEqual(c.ours, want.Elem().Interface()) {
			t.Errorf("%s%s\n got %s\nwant %s", c.call.Fn, jsonOf(c.call.Args), jsonOf(c.ours), a.Out)
			bad++
		}
		if bad > 20 {
			t.Fatal("too many differences")
		}
	}
	t.Logf("%d cases", len(cases))
}

var watchBits = append(append([]string{}, oddBits...), "ß", "ŉ", "ﬁ", "ǅ", "Mac", "cookrew.dev", "\n", "  ", "0", "12", "a-b", "Zoë", "zoe", "Zoe", "_", "Ä", "a", "B", "b")

func watchText(r *rand.Rand, most int) string {
	n := r.Intn(most + 1)
	s := ""
	for range n {
		if r.Intn(3) == 0 {
			s += awkward[r.Intn(len(awkward))]
		} else {
			s += watchBits[r.Intn(len(watchBits))]
		}
	}
	return s
}

func watchNum(r *rand.Rand) float64 {
	switch r.Intn(6) {
	case 0:
		return 0
	case 1:
		return 1
	case 2:
		return float64(r.Intn(5))
	case 3:
		return r.Float64() * 1e6
	case 4:
		return float64(r.Intn(1e7)) - 5e6
	}
	return float64(r.Int63n(1e13))
}

// maybeNil is s or, a third of the time, null (undefined in the TS) with "" ours.
func maybeNil(r *rand.Rand, s string) (any, string) {
	if r.Intn(3) == 0 || s == "" {
		return nil, ""
	}
	return s, s
}

func TestWatchOracle(t *testing.T) {
	r := rand.New(rand.NewSource(13))
	var cases []watchCase
	add := func(fn string, ours any, threw bool, args ...any) {
		if args == nil {
			args = []any{}
		}
		cases = append(cases, watchCase{call: oracleCall{Fn: fn, Args: args}, ours: ours, throws: threw})
	}
	reasons := []string{"bad_credentials", "rate_limited", "provider_required", "password_change_required", "not_sealed", "no_account", "locked", "unknown", ""}
	platforms := []string{"", "darwin", "win32", "linux", "freebsd"}
	urls := []string{"http://192.168.1.4:8639", "http://192.168.1.4:8640/x", "https://mac.tail.ts.net", "http://[::1]:8639", "nope", "", "http://İstanbul.tr:8639", "http://例え.jp:99", "https://a.b:443", "ws://x", "http://user@h:1", "http://h:65536", "http://😀.dev"}
	kinds := []string{"lan", "tailnet", "relay", ""}
	for range 3000 {
		// watch-code.ts
		reason := reasons[r.Intn(len(reasons))]
		var msg *string
		msgArg := any(nil)
		if r.Intn(2) == 0 {
			m := watchText(r, 3)
			msg, msgArg = &m, m
		}
		platformArg, platform := maybeNil(r, platforms[r.Intn(len(platforms))])
		add("inviteRefusal", inviteRefusal(reason, msg, platform), false, reason, msgArg, platformArg)
		st := watchStateView{Claims: watchNum(r)}
		seen, exp, now := watchNum(r), watchNum(r), watchNum(r)
		add("watchClaimed", watchClaimed(st, seen, exp, now), false, map[string]any{"claims": st.Claims}, seen, exp, now)
		code := watchText(r, 4)
		add("spacedCode", spacedCode(code), false, code)
		var bases []watchCodeBase
		for range r.Intn(4) {
			bases = append(bases, watchCodeBase{Kind: kinds[r.Intn(len(kinds))], URL: urls[r.Intn(len(urls))]})
		}
		if bases == nil {
			bases = []watchCodeBase{}
		}
		addr, has, threw := watchAddress(bases)
		var addrOut *string
		if has {
			addrOut = &addr
		}
		add("typedAddress", addrOut, threw, bases)
		left, ok := timeLeft(exp, now)
		var leftOut *string
		if ok {
			leftOut = &left
		}
		add("timeLeft", leftOut, false, exp, now)
		sentence := watchText(r, 5)
		add("machineCopy", machineCopy(sentence, platform), false, sentence, platformArg)

		// share-client.ts
		var machines []AccountMachine
		for range r.Intn(6) {
			m := AccountMachine{ID: watchText(r, 2), Name: watchText(r, 3), Online: r.Intn(2) == 0, Current: r.Intn(4) == 0}
			if r.Intn(3) > 0 {
				m.Sandbox = &struct {
					By       string  `json:"by"`
					At       float64 `json:"at"`
					HostedBy *struct {
						Account string `json:"account"`
						OrderID string `json:"orderId"`
					} `json:"hostedBy"`
				}{By: "x"}
			}
			machines = append(machines, m)
		}
		if machines == nil {
			machines = []AccountMachine{}
		}
		add("sandboxDevicesOf", sandboxDevicesOf(machines), false, machines)
		name := watchText(r, 4)
		add("shareHead", shareHead(name), false, name)
		add("upper", jsUpperCase(name), false, name)
		files, skipped := float64(r.Intn(4)), float64(r.Intn(3))
		dir := watchText(r, 3)
		add("shareShared", shareShared(dir, files, skipped), false, dir, files, skipped)
		answers := []any{nil, "x", 3, []any{}, map[string]any{}, map[string]any{"why": ""}, map[string]any{"why": 4}, map[string]any{"why": watchText(r, 3)}, map[string]any{"ok": false, "why": watchText(r, 2), "exists": true}}
		ans := answers[r.Intn(len(answers))]
		raw, _ := json.Marshal(ans)
		add("refusalOf", shareRefusal(raw), false, ans)
		task := watchText(r, 3)
		replace := r.Intn(2) == 0
		add("shareOptions", shareOptions(task, replace), false, task, replace)
		var cnt *float64
		cntArg := any(nil)
		if r.Intn(3) > 0 {
			n := float64(r.Intn(400))
			cnt, cntArg = &n, n
		}
		add("count", shareCount(cnt, "+"), false, cntArg, "+")
		applied := shareApplied{OK: r.Intn(2) == 0, How: []string{"clean", "3way"}[r.Intn(2)], Files: float64(r.Intn(3)), Why: watchText(r, 3)}
		add("applyWords", shareApplyWords(applied), false, map[string]any{"ok": applied.OK, "how": applied.How, "files": applied.Files, "why": applied.Why})
		said := []any{true, false, "true", 1, nil}[r.Intn(5)]
		saidRaw, _ := json.Marshal(said)
		pa := []string{"same", "not-same", "later"}[r.Intn(3)]
		add("answerFailed", peerAnswerFailed(pa, saidRaw), false, pa, said)

		// the sheets' words
		var peer *waitingPeer
		var peerArg any
		if r.Intn(4) > 0 {
			peer = &waitingPeer{DeviceID: watchText(r, 4), Mine: []string{watchText(r, 1), watchText(r, 1)}, Theirs: []string{watchText(r, 2)}}
			peerArg = peer
		}
		failed := r.Intn(5) == 0
		add("peerSheet", peerSheetTexts(peer, failed), false, peerArg, failed)
		var pending []pendingWatchKey
		for range r.Intn(3) {
			pending = append(pending, pendingWatchKey{DeviceID: watchText(r, 2), X: "x", Words: []string{watchText(r, 1), watchText(r, 1), "six"}})
		}
		if pending == nil {
			pending = []pendingWatchKey{}
		}
		noteArg, note := maybeNil(r, []string{"", watchKeyChanged}[r.Intn(2)])
		add("watchSealWords", watchSealTexts(pending, note), false, pending, noteArg)
		review := shareReview{ReviewID: "r", Text: watchText(r, 4), Cut: r.Intn(2) == 0, BaseChanged: r.Intn(2) == 0, Files: []shareFileRow{}}
		for range r.Intn(3) {
			f := shareFileRow{Path: watchText(r, 3)}
			if r.Intn(3) > 0 {
				a, d := float64(r.Intn(50)), float64(r.Intn(50))
				f.Adds, f.Dels = &a, &d
			}
			review.Files = append(review.Files, f)
		}
		add("changesBody", changesBodyTexts(review), false, review)
	}
	// watchSealWords with note null and "" pending: nothing (the view returns null).
	add("watchSealWords", watchSealTexts(nil, ""), false, []any{}, nil)
	add("shareCopy", shareCopyTable(), false)
	checkWatchOracle(t, cases)
}

// shareCopyTable is SHARE_COPY's strings by their TS keys (the oracle's view of shareCopy).
func shareCopyTable() map[string]string {
	return shareCopy
}
