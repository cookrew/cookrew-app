package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// M02's words and rules against the renderer's own (parity/oracle/security.mjs),
// on random input that leans on what breaks ports: İ, CJK, emoji, NBSP, line
// separators, stray percent signs and half a UTF-8 sequence.

func askSecurityOracle(t *testing.T, calls []oracleCall) []json.RawMessage {
	t.Helper()
	var in bytes.Buffer
	for _, c := range calls {
		line, _ := json.Marshal(c)
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/security.mjs")
	cmd.Stdin = &in
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v\n%s", err, stderr.String())
	}
	var answers []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<24)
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

func TestSecurityCopyMatchesRenderer(t *testing.T) {
	var tables map[string]string
	if err := json.Unmarshal(askSecurityOracle(t, []oracleCall{{Fn: "tables"}})[0], &tables); err != nil {
		t.Fatal(err)
	}
	for key, ours := range securityCopy {
		if theirs, ok := tables[key]; !ok {
			t.Errorf("%s: no such key in the renderer", key)
		} else if ours != theirs {
			t.Errorf("%s:\n ours   %q\n theirs %q", key, ours, theirs)
		}
	}
	var choices []string
	for _, c := range lockChoices {
		choices = append(choices, fmt.Sprintf("%d=%s", c.ms, c.label))
	}
	if got := strings.Join(choices, ","); got != tables["LOCK_CHOICES"] {
		t.Errorf("LOCK_CHOICES %q, renderer %q", got, tables["LOCK_CHOICES"])
	}
	if fmt.Sprint(minPassword) != tables["MIN_PASSWORD"] || minAccountPassword != minPassword {
		t.Errorf("MIN_PASSWORD %d/%d, renderer %s", minPassword, minAccountPassword, tables["MIN_PASSWORD"])
	}
	// Every sc() key a view reads is in the table.
	sources, _ := filepath.Glob("*.go")
	keyRe := regexp.MustCompile(`\bsc\("([^"]+)"\)`)
	for _, path := range sources {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		src, _ := os.ReadFile(path)
		for _, m := range keyRe.FindAllSubmatch(src, -1) {
			if _, ok := securityCopy[string(m[1])]; !ok {
				t.Errorf("%s reads %s, which is not in the table", path, m[1])
			}
		}
	}
}

var oddBits = []string{"İ", "ı", "中文", "密码", "🙂", "👩‍💻", "é", "e\u0301", " ", "\t", "\u00a0", "\u2028", "\u3000", "\ufeff", "/", "+", "%", "%E2%82", "%41", "%zz", "#", "?", "=", "&", "Mac", "MAC", "Mac’s", "iMac", "Macintosh", "１２", "٣", "0", "7", "x", "-", "_"}

func oddString(r *rand.Rand, n int) string {
	var b strings.Builder
	for i := r.Intn(n + 1); i > 0; i-- {
		if r.Intn(3) == 0 {
			b.WriteString(oddBits[r.Intn(len(oddBits))])
		} else {
			b.WriteByte("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_ "[r.Intn(65)])
		}
	}
	return b.String()
}

func tokenish(r *rand.Rand) string {
	const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_"
	n := []int{8, 15, 16, 20, 43, 44, 128, 129}[r.Intn(8)]
	var b strings.Builder
	for i := 0; i < n; i++ {
		b.WriteByte(alpha[r.Intn(len(alpha))])
	}
	if r.Intn(5) == 0 {
		return b.String() + oddBits[r.Intn(len(oddBits))]
	}
	return b.String()
}

func pastedLine(r *rand.Rand) string {
	schemes := []string{"https://", "http://", "HTTPS://", "https:/", `https:\\`, "ftp://", "foo:", "foo://", "javascript:", "", " https://", "\u00a0https://"}
	hosts := []string{"cookrew.dev", "192-168-2-40.abc.d.cookrew.dev:8643", "例え.jp", "İstanbul.tr", "😀.dev", "a b", "", "[::1]", "[::1", "1.2.3.999", "1.2.3.4", "0x7f.1", "x:99999", "x:65535", "user@host", "@host", "xn--nxasmq6b", "exa%20mple", "UPPER.Example"}
	paths := []string{"", "/", "/console", "/a b", "/中文", "/?", "\\x"}
	var b strings.Builder
	b.WriteString(schemes[r.Intn(len(schemes))])
	b.WriteString(hosts[r.Intn(len(hosts))])
	b.WriteString(paths[r.Intn(len(paths))])
	if r.Intn(2) == 0 {
		b.WriteString("?")
		for i := r.Intn(3); i >= 0; i-- {
			switch r.Intn(4) {
			case 0:
				b.WriteString("token=" + tokenish(r))
			case 1:
				b.WriteString(oddString(r, 4) + "=" + oddString(r, 6))
			case 2:
				b.WriteString("tok%65n=" + tokenish(r))
			default:
				b.WriteString("token=")
			}
			b.WriteString("&")
		}
	}
	if r.Intn(3) > 0 {
		b.WriteString("#")
		if r.Intn(2) == 0 {
			b.WriteString("/")
		}
		for i := r.Intn(3); i >= 0; i-- {
			switch r.Intn(4) {
			case 0:
				b.WriteString("pair=" + tokenish(r))
			case 1:
				b.WriteString("code=" + tokenish(r))
			case 2:
				b.WriteString(oddString(r, 5))
			default:
				b.WriteString("pair=" + oddString(r, 20))
			}
			b.WriteString("&")
		}
	}
	if r.Intn(6) == 0 {
		return tokenish(r)
	}
	if r.Intn(8) == 0 {
		return oddString(r, 30)
	}
	return b.String()
}

func TestSecurityWordsMatchRenderer(t *testing.T) {
	type wordCase struct {
		call oracleCall
		ours any
	}
	var cases []wordCase
	add := func(ours any, fn string, args ...any) {
		cases = append(cases, wordCase{oracleCall{fn, args}, ours})
	}
	r := rand.New(rand.NewSource(2))
	reasons := []string{"bad_credentials", "second_factor", "bad_code", "bad_recovery", "expired", "not_offered", "too_many_attempts", "denied",
		"password_change_required", "no_account", "session-expired", "offline", "rate_limited", "cancelled", "last_device", "unsupported", "weird_new"}
	doings := []string{"FACTORS", "CODES", "SAVE_CODES", "LOCK", "REMOVE_FACTOR", "TOTP_ENROL", "TOTP_CONFIRM", "PASSWORD", "RESUME"}
	const day = int64(86_400_000)
	for i := 0; i < 3000; i++ {
		// The factor ladder.
		var f *factorsView
		var fj any
		if r.Intn(6) > 0 {
			f = &factorsView{Totp: r.Intn(2) == 0, MustChangePassword: r.Intn(3) == 0, Registry: "https://" + oddString(r, 8)}
			pk := []any{}
			for n := r.Intn(4); n > 0; n-- {
				p := passkeySummary{ID: tokenish(r), Name: oddString(r, 12), AddedAt: 1_700_000_000_000 + r.Int63n(400)*day}
				f.Passkeys = append(f.Passkeys, p)
				pk = append(pk, p)
			}
			fj = map[string]any{"totp": f.Totp, "passkeys": pk, "mustChangePassword": f.MustChangePassword, "registry": f.Registry}
		}
		var rows [][]string
		for _, row := range factorRows(f) {
			rows = append(rows, []string{row.ID, row.Label, row.State, row.Action, row.Factor})
		}
		add(rows, "factorRows", fj)
		add(mustChangeBanner(f), "mustChangeBanner", fj)
		reg := "https://" + oddString(r, 10)
		note, url := passkeyElsewhere(reg)
		add([]string{note, url}, "passkeyElsewhere", reg)

		// The lock.
		ms := []int64{0, -1, 60_000, 300_000, 900_000, 1_800_000, 90_000, 150_000, 149_999, 7_200_000, r.Int63n(10_000_000) - 1000}[r.Intn(11)]
		add(lockLabel(ms), "lockLabel", ms)
		add(lockRowLabel(ms), "lockRowLabel", ms)
		var saved *int64
		var left *int
		if r.Intn(2) == 0 {
			v := 1_700_000_000_000 + r.Int63n(400)*day
			saved = &v
		}
		if r.Intn(2) == 0 {
			v := r.Intn(11)
			left = &v
		}
		gotSaved, label := rescueState(saved, left)
		add([]any{gotSaved, label}, "rescueState", saved, left)
		count := r.Intn(6) - 1
		names := []string{}
		for n := r.Intn(3); n > 0; n-- {
			names = append(names, oddString(r, 10))
		}
		add(lockWaitingSentence(count, names), "lockWaitingSentence", count, names)
		var outcome *unlockAnswer
		var oj any
		yes, nope := true, false
		switch r.Intn(6) {
		case 1:
			outcome, oj = &unlockAnswer{OK: &yes}, map[string]any{"ok": true}
		case 2:
			n := r.Intn(6)
			outcome, oj = &unlockAnswer{OK: &nope, Reason: "wrong", TriesLeft: n}, map[string]any{"ok": false, "reason": "wrong", "triesLeft": n}
		case 3:
			n := r.Intn(200_000)
			outcome, oj = &unlockAnswer{OK: &nope, Reason: "paused", PausedForMs: n}, map[string]any{"ok": false, "reason": "paused", "pausedForMs": n}
		case 4:
			outcome, oj = &unlockAnswer{OK: &nope, Reason: "no-account"}, map[string]any{"ok": false, "reason": "no-account"}
		case 5:
			reason, msg := reasons[r.Intn(len(reasons))], ""
			if r.Intn(2) == 0 {
				msg = oddString(r, 15)
			}
			outcome = &unlockAnswer{OK: &nope, Reason: "unproven", Refusal: reason, Message: msg}
			m := map[string]any{"ok": false, "reason": "unproven", "refusal": reason}
			if msg != "" {
				m["message"] = msg
			}
			oj = m
		}
		pending := r.Intn(2) == 0
		line, waiting := lockNote(outcome, count, names, pending)
		add([]string{line, waiting}, "lockNote", oj, count, names, pending)

		// Passwords.
		next := oddString(r, 18)
		confirm := next
		if r.Intn(2) == 0 {
			confirm = oddString(r, 18)
		}
		canGo, fpNote := firstPasswordView(next, confirm)
		add([]any{canGo, fpNote}, "firstPasswordView", next, confirm)
		current := oddString(r, 3)
		strong := jsLen(next) >= minPassword
		tag := ""
		if next != "" {
			tag = passwordStrength(next)
		}
		add([]any{strong, current != "" && strong, tag}, "newPasswordReady", current, next)
		st := source.AccountStatus{LockWaits: []string{"", "set-password", "type-password"}[r.Intn(3)], FromTerminal: r.Intn(3) == 0}
		st.Locked = r.Intn(3) == 0
		if r.Intn(4) > 0 {
			st.Username = oddString(r, 6)
		}
		later := r.Intn(3) == 0
		sj := map[string]any{"username": nil, "lockWaits": nil, "fromTerminal": st.FromTerminal, "locked": st.Locked}
		if st.Username != "" {
			sj["username"] = st.Username
		}
		if st.LockWaits != "" {
			sj["lockWaits"] = st.LockWaits
		}
		add(shouldAskAccountPassword(st, later), "shouldAskAccountPassword", sj, later)

		// Refusals and the ladder.
		reason, msg, user := reasons[r.Intn(len(reasons))], "", ""
		if r.Intn(3) == 0 {
			msg = oddString(r, 15)
		}
		if r.Intn(2) == 0 {
			user = oddString(r, 6)
		}
		doing := doings[r.Intn(len(doings))]
		add(refusedSentence(doing, reason, msg, user), "refusedSentence", doing, reason, msg, user)
		add(ladderIsOver(reason), "ladderIsOver", reason)
		typed := oddString(r, 10)
		add(totpTyped(typed), "totpTyped", typed)
		add(sixDigits.MatchString(totpTyped(typed)), "totpReady", totpTyped(typed))

		// The Not paired card.
		platform := []string{"", "darwin", "win32", "linux", "unknown"}[r.Intn(5)]
		scope := []string{"none", "read-only"}[r.Intn(2)]
		add(reauthMessage(scope, platform), "reauthMessage", scope, platform)
		sentence := oddString(r, 20)
		add(machineSentence(sentence, platform), "machineSentence", sentence, platform)
		pasted := pastedLine(r)
		add(tokenFromInput(pasted), "tokenFromInput", pasted)
		add(connectCodeFromInput(pasted), "connectCodeFromInput", pasted)
		var tries, retry *int64
		message := oddString(r, 12)
		switch r.Intn(4) {
		case 0:
			v := int64(r.Intn(4))
			tries = &v
		case 1:
			v := int64(r.Intn(130_000))
			retry = &v
			message += []string{"", " Try again in a minute.", " Try again in 12 s.", " Try again in 12 s. "}[r.Intn(4)]
		}
		add(refusalLine(message, tries, retry), "refusalLine", message, tries, retry)
	}
	for _, f := range []string{"totp", "passkey"} {
		add(removeFactorPrompt(f), "removeFactorPrompt", f)
	}

	calls := make([]oracleCall, len(cases))
	for i, c := range cases {
		calls[i] = c.call
	}
	answers := askSecurityOracle(t, calls)
	failed := map[string]int{}
	total := 0
	for i, c := range cases {
		ours, _ := json.Marshal(c.ours)
		var want, got any
		json.Unmarshal(answers[i], &want)
		json.Unmarshal(ours, &got)
		if fmt.Sprint(want) != fmt.Sprint(got) {
			failed[c.call.Fn]++
			total++
			if total <= 25 {
				args, _ := json.Marshal(c.call.Args)
				t.Errorf("%s%s:\n ours   %s\n theirs %s", c.call.Fn, args, ours, answers[i])
			}
		}
	}
	t.Logf("%d cases against the renderer, %d differ %v", len(cases), total, failed)
}
