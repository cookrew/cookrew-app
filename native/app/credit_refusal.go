package app

import (
	"regexp"
	"strings"
)

// THE DAY'S MODEL CREDIT IS USED UP (2026-12-20). Cookrew Cloud's gateway
// refuses with a 429 and its own sentence; the harness prints it as an API
// error after whatever the turn had already said, so it stood last in a reply,
// under the fold, and a refusal alone read as "too many requests, try again in
// a moment". Here it is recognised wherever it stands last, and said plainly
// with when the credit is back.

// creditRefusedRe is the gateway's two credit sentences (gateway/src/refusal.ts:
// user_daily_limit, global_daily_limit); either apostrophe.
var creditRefusedRe = regexp.MustCompile(`today[’']s (?:Cookrew Cloud )?model credit`)

// Copy for the two refusals, keyed as m17RefusalKind names them.
const (
	creditUsedUp   = "Today’s Cookrew Cloud model credit is used up. It is back at 00:00 Beijing time."
	creditAllGiven = "Cookrew Cloud’s model credit for today is used up for everyone. It is back at 00:00 Beijing time."
)

// creditRefusalKind is "credit" for the user's own day used up, "credit-all"
// for everyone's, "" for a line that is neither.
func creditRefusalKind(line string) string {
	switch {
	case !creditRefusedRe.MatchString(line):
		return ""
	case strings.Contains(line, "for everyone"):
		return "credit-all"
	}
	return "credit"
}

// lastLine is a text's last line that is not blank, trimmed.
func lastLine(text string) string {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := jsTrim(lines[i]); line != "" {
			return line
		}
	}
	return ""
}

// creditRefusal is a reply's last line when the turn ended on the credit
// refusal, "" otherwise: a refusal the harness printed (turnFailedRe) that
// carries one of the gateway's credit sentences.
func creditRefusal(text string) string {
	line := lastLine(text)
	if line == "" || !turnFailedRe.MatchString(line) || creditRefusalKind(line) == "" {
		return ""
	}
	return line
}

// creditNotice is what a reply that ended on the credit refusal says under
// its words, "" for any other reply.
func creditNotice(text string) string {
	return m17RefusedCopy[creditRefusalKind(creditRefusal(text))]
}
