package app

import (
	"encoding/json"
	"math/rand/v2"
	"strings"
	"testing"
)

// The pair code's words and its shape against pair-code.ts (parity/oracle/teams.mjs).
func TestP5PairCodeMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 25))
	alphabet := []string{"a", "B", "7", "-", " ", "\t", "\u00a0", "\u3000", "ß", "İ", "ı", "中", "é", "\ufeff", "\u2009", "x"}
	var cases []teamsCase
	for _, code := range []string{"", "abcd-efgh", "ABCDEFGH", " ab cd ef gh ", "abc", "abcdefghi", "ßßßß", "ab-cd-ef-gh"} {
		cases = append(cases, teamsCase{call: oracleCall{"dashedCode", []any{code}}, ours: p5DashedCode(code)})
	}
	for i := 0; i < 1500; i++ {
		var b strings.Builder
		for j := r.IntN(14); j > 0; j-- {
			b.WriteString(alphabet[r.IntN(len(alphabet))])
		}
		code := b.String()
		cases = append(cases, teamsCase{call: oracleCall{"dashedCode", []any{code}}, ours: p5DashedCode(code)})
	}
	for _, name := range []string{"Studio Mac", "İlkay’s “phone”", "中文 😀", ""} {
		cases = append(cases, teamsCase{call: oracleCall{"pairCopy", []any{name}}, ours: p5Plain(map[string]any{
			"PRIMARY": p5PairPrimary, "META": p5PairMeta, "WHERE": p5PairWhere, "HEAD": p5PairHead,
			"CONSEQUENCE": p5PairConsequence, "PASSWORD": p5PairPassword, "WAITING": p5PairWaiting,
			"WORDS": p5PairWords, "WORDS_FROM": p5PairWordsFrom(name), "WORDS_NOTE": p5PairWordsNote,
			"SAME": p5PairSame, "NOT_SAME": p5PairNotSame, "DONE": p5PairDone, "AGAIN": p5PairAgain,
			"EXPIRED": p5PairExpired, "LEFT": p5PairLeft(name), "JOINED": p5PairJoined(name),
			"PHONE_PAIRED": p5PairPhoneOK, "PHONE_DROPPED": p5PairDropped, "PHONE_DROPPED_JOINED": p5PairDroppedJoined(name),
			"REMOVE": p5PairRemove, "REMOVING": p5PairRemoving, "REMOVED": p5PairRemoved(name),
			"REMOVE_FAILED": p5PairRemoveFail, "KEEP_FAILED": p5PairKeepFailed, "WATCH_PAIRED": p5PairWatchOK,
		})})
	}
	checkTeams(t, cases)
}

// p5Plain is v as the oracle's answer decodes: nested maps as map[string]any.
func p5Plain(v map[string]any) map[string]any {
	raw, _ := json.Marshal(v)
	var out map[string]any
	json.Unmarshal(raw, &out)
	return out
}
