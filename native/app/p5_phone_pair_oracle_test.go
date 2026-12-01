package app

import (
	"encoding/json"
	"math/rand/v2"
	"strings"
	"testing"
)

// The console's pair page against console-pair.ts and phone-pair.ts
// (parity/oracle/teams.mjs): the code's shape, the words, the box, the address.
func TestP5PhonePairMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(7, 25))
	var cases []teamsCase
	alphabet := []string{"a", "B", "7", "-", " ", "\t", "\u00a0", "ß", "İ", "中", "#", "k7qm-3xra", "%E4%B8%AD"}
	for i := 0; i < 800; i++ {
		var b strings.Builder
		for j := r.IntN(16); j > 0; j-- {
			b.WriteString(alphabet[r.IntN(len(alphabet))])
		}
		typed := b.String()
		code, ok := p5CanonicalCode(typed)
		var ours *string
		if ok {
			c := code
			ours = &c
		}
		cases = append(cases, teamsCase{call: oracleCall{"canonicalCode", []any{typed}}, ours: ours})
		cases = append(cases, teamsCase{call: oracleCall{"plainPairCode", []any{typed}}, ours: p5PlainPairCode(typed)})
	}
	for _, name := range []string{"Studio Mac", "İlkay", ""} {
		cases = append(cases, teamsCase{call: oracleCall{"pairPage", []any{name}}, ours: p5Plain(map[string]any{
			"HEAD": p5PageHead, "LEAD": p5PageLead, "CODE": p5PageCodeLabel, "GO": p5PageGo, "AS": p5PageAs(name),
			"NOT_YOU": p5PageNotYou, "SIGNING_OUT": "Signing out…", "CHECKING": p5PageChecking, "JOINING": p5PageJoining,
			"FINDING": p5PageFinding, "WORDS": p5PageWords, "WAITING": p5PageWaiting, "DONE": p5PageDone,
			"SHAPE": p5PageShape, "BAD_CODE": p5PageBadCode, "USED_UP": p5PageUsedUp, "WRONG_HERE": p5PageWrongHere,
			"BURNED": p5PageBurned, "PAUSED": p5PagePaused, "RATE": p5PageRate(60), "LOCKED": p5PageLocked,
			"NO_COMPUTER": p5PageNoComputer, "NO_COMPUTER_AS": p5PageNoComputerAs(name), "SESSION_ENDED": p5PageEnded,
			"REMOVED": p5PageRemoved, "CLAIM_FAILED": p5PageClaimFail, "REFUSED": p5PageRefused, "TIMED_OUT": p5PageTimedOut,
			"UNREADABLE": p5PageUnreadable, "OFFLINE": p5PageOffline,
		})})
	}

	// The ceremony's cryptography: a real key pair here, the Mac's half sealed by the renderer,
	// then opened here; the words compared both ways on the same inputs.
	machine := "6f1d0c3a-2b4e-4f5a-9c8d-0e1f2a3b4c5d"
	for i := 0; i < 12; i++ {
		priv, pub, err := p5PairNewKey()
		if err != nil {
			t.Fatal(err)
		}
		nonce, secret := p5PairRandom(p5PairNonceBytes), p5PairRandom(p5PairSecretBytes)
		pubB := p5PairB64(pub)

		// The commitment is the renderer's, for the same key and secret.
		commit, _ := askTeamsOracle(t, []oracleCall{{Fn: "commit", Args: []any{pubB, p5PairB64(secret)}}})[0].Out, error(nil)
		var oracleCommit string
		json.Unmarshal(commit, &oracleCommit)
		if got := p5PairB64(p5PairCommitOf(pub, secret)); got != oracleCommit {
			t.Fatalf("commit: ours %s, oracle %s", got, oracleCommit)
		}

		// The Mac's half, sealed by the renderer to this key; then the words, both ways.
		link := "https://console.cookrew.dev/d/" + machine + "#code=abc"
		raw, _ := askTeamsOracle(t, []oracleCall{{Fn: "sealFor", Args: []any{pubB, p5PairB64(nonce), p5PairB64(secret), machine, link}}})[0].Out, error(nil)
		var sealed struct {
			Mac   string          `json:"mac"`
			Box   json.RawMessage `json:"box"`
			Threw string          `json:"threw"`
		}
		if err := json.Unmarshal(raw, &sealed); err != nil {
			t.Fatal(err)
		}
		if sealed.Threw != "" {
			t.Fatalf("the renderer threw: %s", sealed.Threw)
		}
		in := p5PairWordsInput{phone: pub, mac: decodeBase64Url(sealed.Mac), nonce: nonce, secret: secret}
		mineWords, err := p5PairWordsOf(in)
		if err != nil {
			t.Fatal(err)
		}
		wantWords, _ := askTeamsOracle(t, []oracleCall{{Fn: "pairWords", Args: []any{pubB, sealed.Mac, p5PairB64(nonce), p5PairB64(secret)}}})[0].Out, error(nil)
		var oracleWords []string
		if err := json.Unmarshal(wantWords, &oracleWords); err != nil || strings.Join(oracleWords, " ") != strings.Join(mineWords, " ") {
			t.Fatalf("words: ours %v, oracle %s", mineWords, wantWords)
		}
		h := p5PairOpenHandoff(priv, in, machine, sealed.Box)
		if h == nil || h.URL != link {
			t.Fatalf("the renderer's box did not open here: %v (%s)", h, sealed.Box)
		}
		if p5PairOpenHandoff(priv, in, "00000000-0000-4000-8000-000000000000", sealed.Box) != nil {
			t.Fatal("a box opened for another machine")
		}
		if addr := p5PairHandoffAddress(h, "https://console.cookrew.dev"); addr != link {
			t.Fatalf("address: %q", addr)
		}
		for _, bad := range []string{"https://elsewhere.dev/d/" + machine, "https://console.cookrew.dev/d/x", "https://console.cookrew.dev/d/" + machine + "?a=1", "https://console.cookrew.dev/d/" + machine + "#other=1"} {
			oracleBad, _ := askTeamsOracle(t, []oracleCall{{Fn: "handoffAddressOf", Args: []any{bad, machine, "https://console.cookrew.dev"}}})[0].Out, error(nil)
			if strings.TrimSpace(string(oracleBad)) != "null" {
				t.Fatalf("oracle accepted %s (%s)", bad, oracleBad)
			}
			if p5PairHandoffAddress(&p5PairHandoff{URL: bad, Machine: machine}, "https://console.cookrew.dev") != "" {
				t.Fatalf("we accepted %s", bad)
			}
		}
	}
	// A claim's answer: the renderer's reading of it, and ours.
	for _, body := range []string{
		`{"ok":true,"machine":"` + machine + `","mac":"` + p5PairB64(make([]byte, 32)) + `","nonce":"` + p5PairB64(make([]byte, 16)) + `"}`,
		`{"ok":false,"machine":"` + machine + `","mac":"","nonce":""}`,
		`{"ok":true,"machine":"nope","mac":"` + p5PairB64(make([]byte, 32)) + `","nonce":"` + p5PairB64(make([]byte, 16)) + `"}`,
		`{"ok":true,"machine":"` + machine + `","mac":"` + p5PairB64(make([]byte, 31)) + `","nonce":"` + p5PairB64(make([]byte, 16)) + `"}`,
		`null`,
	} {
		want, _ := askTeamsOracle(t, []oracleCall{{Fn: "readClaim", Args: []any{json.RawMessage(body)}}})[0].Out, error(nil)
		mac, nonce, m, ok := p5PairReadClaimAnswer(json.RawMessage(body))
		ours := map[string]any{"mac": p5PairB64(mac), "nonce": p5PairB64(nonce), "machine": m}
		if !ok {
			ours = nil
		}
		var oracle any
		json.Unmarshal(want, &oracle)
		if (oracle == nil) != !ok || (ok && (oracle.(map[string]any)["machine"] != m || oracle.(map[string]any)["mac"] != p5PairB64(mac))) {
			t.Fatalf("claim %s: ours %v, oracle %s", body, ours, want)
		}
	}
	checkTeams(t, cases)
}
