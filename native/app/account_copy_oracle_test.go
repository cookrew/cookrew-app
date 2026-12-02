package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The account's words against the renderer's own (parity/oracle/account-copy.mjs).

type oracleCall struct {
	Fn   string `json:"fn"`
	Args []any  `json:"args"`
}

func askAccountOracle(t *testing.T, calls []oracleCall) []json.RawMessage {
	t.Helper()
	var in bytes.Buffer
	for _, c := range calls {
		line, _ := json.Marshal(c)
		in.Write(append(line, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/account-copy.mjs")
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

func TestAccountCopyMatchesRenderer(t *testing.T) {
	var tables map[string]string
	if err := json.Unmarshal(askAccountOracle(t, []oracleCall{{Fn: "tables"}})[0], &tables); err != nil {
		t.Fatal(err)
	}
	for key, ours := range accountCopyTable {
		theirs, ok := tables[key]
		if !ok {
			t.Errorf("%s: no such key in the renderer", key)
		} else if ours != theirs {
			t.Errorf("%s:\n ours   %q\n theirs %q", key, ours, theirs)
		}
	}
	if got := strings.Join(deleteAccountTakes, "\n"); got != tables["DELETE.TAKES"] {
		t.Errorf("DELETE_ACCOUNT_TAKES differs:\n%q\n%q", got, tables["DELETE.TAKES"])
	}
	if got := strings.Join(deleteAccountKeeps, "\n"); got != tables["DELETE.KEEPS"] {
		t.Errorf("DELETE_ACCOUNT_KEEPS differs")
	}

	// Every key the views read is a key of the table, and every inline word is in its file.
	sources, _ := filepath.Glob("account_*.go")
	keyRe := regexp.MustCompile(`\bcp\("([^"]+)"\)`)
	v3Re := regexp.MustCompile(`\bv3\("([^"]+)"`)
	litRe := regexp.MustCompile(`\blit\("([^"]+)", ("(?:[^"\\]|\\.)*")\)`)
	files := rendererFiles(t)
	keys, lits := 0, 0
	for _, path := range sources {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		src, _ := os.ReadFile(path)
		for _, m := range keyRe.FindAllSubmatch(src, -1) {
			keys++
			if _, ok := accountCopyTable[string(m[1])]; !ok {
				t.Errorf("%s reads %s, which is not in the table", path, m[1])
			}
		}
		for _, m := range v3Re.FindAllSubmatch(src, -1) {
			keys++
			if _, ok := accountCopyTable["V3."+string(m[1])]; !ok {
				t.Errorf("%s reads V3.%s, which is not in the table", path, m[1])
			}
		}
		for _, m := range litRe.FindAllSubmatch(src, -1) {
			lits++
			text, err := strconv.Unquote(string(m[2]))
			if err != nil {
				t.Fatal(err)
			}
			body, ok := files[string(m[1])]
			if !ok {
				t.Errorf("%s: no renderer file %s", path, m[1])
			} else if !strings.Contains(body, text) {
				t.Errorf("%s: %q is not in %s", path, text, m[1])
			}
		}
	}
	t.Logf("%d table keys, %d keys read by the views, %d inline words", len(accountCopyTable), keys, lits)
}

func rendererFiles(t *testing.T) map[string]string {
	files := map[string]string{}
	for _, dir := range []string{"../../src/renderer/src/account", "../../src/renderer/src/new-thing", "../../src/renderer/src"} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if b, err := os.ReadFile(filepath.Join(dir, e.Name())); err == nil {
				files[e.Name()] = string(b)
			}
		}
	}
	return files
}

func TestAccountWordsMatchRenderer(t *testing.T) {
	type wordCase struct {
		call oracleCall
		ours any
	}
	var cases []wordCase
	add := func(ours any, fn string, args ...any) {
		cases = append(cases, wordCase{oracleCall{fn, args}, ours})
	}
	fv := func(f fieldView) []any { return []any{f.Tone, f.Tag, f.Note} }
	reasons := []string{"taken", "bad_username", "weak_password", "rate_limited", "offline", "no_passwords_yet", "legacy", "cancelled",
		"session-expired", "bad_credentials", "second_factor", "bad_code", "bad_recovery", "passkey_refused", "expired", "not_offered",
		"too_many_attempts", "denied", "password_change_required", "last_device", "no_account", "bad_device", "unknown", "something_new",
		"wrong_identity", "link_taken", "locked", "not_found", "already_seated", "weak_passcode", "provider_down"}
	for _, r := range reasons {
		for _, u := range []string{"", "@drej"} {
			add(refusalSentence(r, "", u), "refusalSentence", r, "", u)
			add(seatRefusal(r, "", u), "seatRefusal", r, "", u)
		}
		add(refusalSentence(r, "The registry's own words.", "x"), "refusalSentence", r, "The registry's own words.", "x")
		add(providerRefusal(r, ""), "providerRefusal", r, "")
		add(joinRefusalSentence(r, ""), "joinRefusalSentence", r, "")
	}
	for _, name := range []string{"Drej's MacBook Pro.local", "iPhone", "  .local", "Mac Studio.LOCAL"} {
		add(deviceName(name), "deviceName", name)
		add(revokeSentence(deviceName(name)), "revokeSentence", deviceName(name))
		add(rowInitials(name), "rowInitials", name)
	}
	for _, u := range []string{"drej", "@magpie", "  @x  "} {
		add(signOutSentence(u), "signOutSentence", u)
		add(legacySentence(u), "legacySentence", u)
		add(envIgnoredSentence("@env", u), "envIgnoredSentence", "@env", u)
	}
	for _, pair := range [][2]string{{"drej", ""}, {"drej", "Drej Smith"}, {"", ""}, {"magpie-two", ""}, {"a", "jo.k"}} {
		add(initialsOf(pair[0], pair[1]), "initialsOf", pair[0], pair[1])
	}
	for _, n := range []int{0, 1, 3} {
		add(avatarTitle("drej", n), "avatarTitle", "drej", n)
		add(badMatchNote(n, ""), "badMatchNote", n, "")
		add(badMatchNote(n, "Not that number."), "badMatchNote", n, "Not that number.")
	}
	add(avatarTitle("", 0), "avatarTitle", "", 0)
	add(addDeviceSentence("mac"), "addDeviceSentence", "mac")
	add(addDeviceSentence("phone"), "addDeviceSentence", "phone")
	const now = int64(1_764_547_200_000)
	add(codeExpirySentence(now+600_000, now), "codeExpirySentence", now+600_000, now)
	add(codeExpirySentence(now-1, now), "codeExpirySentence", now-1, now)
	add(registryMismatchSentence("https://a.example", "https://b.example"), "registryMismatchSentence", "https://a.example", "https://b.example")
	add(signInAgainSentence("registry-moved"), "signInAgainSentence", "registry-moved")
	for _, ms := range []int64{0, 4_400, 89_000, 91_000, 3_600_000, 5_500_000, 90_000_000} {
		add(startedAgo(ms), "startedAgo", ms)
	}
	names := []string{"", "drej", "@drej", "Drej", "acct-x", "a b", "magpie"}
	passwords := []string{"", "short", "longenough12", "Long-Enough-1", "a very long passphrase"}
	checks := []string{"free", "taken", "retired", "unknown", "reserved", "invalid", "checking"}
	for _, u := range names {
		for _, p := range passwords {
			sv := signInView(u, p, "")
			add([]any{sv.Lede, fv(sv.Username), fv(sv.Password), sv.Primary, sv.CanGo}, "signInView", u, p, "")
			mv := migrateView(p, p, u)
			add([]any{mv.Lede, fv(mv.Password), fv(mv.Confirm), mv.Primary, mv.CanGo}, "migrateView", p, p, u)
			for _, ch := range checks {
				rv := registerView(u, ch, p, p+"x", "")
				add([]any{rv.Lede, fv(rv.Username), fv(rv.Password), fv(rv.Confirm), rv.Primary, rv.CanGo, rv.CrossesToSignIn}, "registerView", u, ch, p, p+"x", "")
				rv = registerView(u, ch, p, p, "There is no @x yet — take it now.")
				add([]any{rv.Lede, fv(rv.Username), fv(rv.Password), fv(rv.Confirm), rv.Primary, rv.CanGo, rv.CrossesToSignIn}, "registerView", u, ch, p, p, "There is no @x yet — take it now.")
			}
		}
		sv := signInView(u, "pw", "@drej already exists — sign in with your password.")
		add([]any{sv.Lede, fv(sv.Username), fv(sv.Password), sv.Primary, sv.CanGo}, "signInView", u, "pw", "@drej already exists — sign in with your password.")
		for _, ch := range checks {
			ok, note, tone := handleView(normaliseUsername(u), ch)
			add([]any{ok, note, tone}, "handleView", normaliseUsername(u), ch)
		}
	}
	for _, state := range []string{"signin", "register"} {
		for _, r := range []string{"taken", "bad_credentials", "session-expired", "rate_limited", "second_factor", "offline"} {
			for _, check := range []string{"", "free", "taken"} {
				for _, tries := range []int{0, 1, 4, 5} {
					l := crossingFor(state, "@drej", r, "", check, tries)
					add([]any{l.Kind, l.To, l.Sentence}, "crossingFor", state, "@drej", r, "", check, tries)
				}
			}
		}
	}
	for _, label := range []string{"GitHub", "Google"} {
		add(continueLabel(label), "continueLabel", label)
	}
	add(waitingLabel("github"), "waitingLabel", "github")
	add(waitingLabel("google"), "waitingLabel", "google")
	for _, code := range []string{"7kq4-m2xb", "7KQ4M2XB", " 7KQ4 · M2XB ", "7KQ4-M2X0", "ABCD-EFGI", "", "7KQ4-M2XBB"} {
		add(normaliseJoinCode(code), "normaliseJoinCode", code)
	}
	ended := int64(5)
	seats := []accountSeat{
		{ID: "a", Account: "ann", Source: "granted", By: "drej", CreatedAt: now - 86_400_000},
		{ID: "b", Account: "bo", Source: "bought", CreatedAt: now - 3*86_400_000},
		{ID: "c", Account: "cy", Source: "granted", CreatedAt: now, EndedAt: &ended},
	}
	for _, seat := range seats {
		add(seatSentence(seat), "seatSentence", seatJSON(seat))
		held := seat
		held.Team = "@drej/support"
		add(heldLine(held), "heldLine", seatJSON(held))
	}
	for _, row := range []accountServing{
		{Title: "Support", Access: "account", Seats: seats},
		{Title: "Paid", Access: "paid", PriceUSD: "12", Seats: seats[:1]},
		{Title: "Paid free", Access: "paid"},
	} {
		var js []any
		for _, s := range row.Seats {
			js = append(js, seatJSON(s))
		}
		if js == nil {
			js = []any{}
		}
		in := map[string]any{"title": row.Title, "access": row.Access, "seats": js}
		if row.PriceUSD != "" {
			in["priceUsd"] = row.PriceUSD
		}
		add(servingLine(row), "servingLine", in)
	}
	q := accountQueue{
		Pending: []accountPending{{ID: "p1", Device: "iPhone", Address: "Tokyo", At: now - 70_000}, {ID: "p2", Device: "Mac Studio", At: now - 5_000}},
		Answered: []accountAnswered{{ID: "a1", Subject: "Mac mini", Outcome: "joined", At: now - 3_600_000},
			{ID: "a2", Subject: "iPad", Outcome: "denied", At: now - 2*3_600_000}, {ID: "a3", Subject: "Old", Outcome: "joined", At: now - 8*86_400_000}},
	}
	var rows []any
	for _, r := range queueRows(q, "drej", now) {
		rows = append(rows, []any{r.ID, r.Initials, r.Lead, r.Detail, r.MatchLabel, r.Chip})
	}
	qj := map[string]any{"pending": []any{}, "answered": []any{}}
	for _, p := range q.Pending {
		qj["pending"] = append(qj["pending"].([]any), map[string]any{"id": p.ID, "kind": "join", "device": p.Device, "address": p.Address, "at": p.At, "expiresAt": now + 1, "state": "waiting"})
	}
	for _, a := range q.Answered {
		qj["answered"] = append(qj["answered"].([]any), map[string]any{"id": a.ID, "kind": "join", "outcome": a.Outcome, "subject": a.Subject, "at": a.At})
	}
	add(rows, "queueView", qj, "drej", now)

	calls := make([]oracleCall, len(cases))
	for i, c := range cases {
		calls[i] = c.call
	}
	answers := askAccountOracle(t, calls)
	failed := 0
	for i, c := range cases {
		ours, _ := json.Marshal(c.ours)
		var want, got any
		json.Unmarshal(answers[i], &want)
		json.Unmarshal(ours, &got)
		if fmt.Sprint(want) != fmt.Sprint(got) {
			failed++
			if failed <= 25 {
				t.Errorf("%s%v:\n ours   %s\n theirs %s", c.call.Fn, c.call.Args, ours, answers[i])
			}
		}
	}
	t.Logf("%d cases against the renderer, %d differ", len(cases), failed)
}

func seatJSON(s accountSeat) map[string]any {
	m := map[string]any{"id": s.ID, "team": s.Team, "account": s.Account, "source": s.Source, "createdAt": s.CreatedAt}
	if s.By != "" {
		m["by"] = s.By
	}
	if s.EndedAt != nil {
		m["endedAt"] = *s.EndedAt
	}
	return m
}
