package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The owner's 13:13 turn in the sandbox (12-20): two paragraphs of work, then the gateway's refusal last.
const creditTurn = "I've mapped the environment.\n\nChrome is installed. Now I'll build the game file.\n\n" +
	"API Error: Request rejected (429) · Cookrew Cloud: You have used today’s Cookrew Cloud model credit. It renews at midnight, China time (UTC+8)."

const creditAlone = "API Error: Request rejected (429) · Cookrew Cloud: You have used today’s Cookrew Cloud model credit. It renews at midnight, China time (UTC+8)."

const creditEveryone = "API Error: Request rejected (429) · Cookrew Cloud: Cookrew Cloud has used all of today’s model credit for everyone. It renews at midnight, China time (UTC+8)."

func TestCreditRefusalIsReadWhereItStandsLast(t *testing.T) {
	for _, tc := range []struct{ name, text, notice string }{
		{"after the turn's own words", creditTurn, creditUsedUp},
		{"alone", creditAlone, creditUsedUp},
		{"blank lines after it", creditAlone + "\n\n", creditUsedUp},
		{"everyone's credit", "Working on it.\n" + creditEveryone, creditAllGiven},
		{"a plain apostrophe", "API Error: Request rejected (429) · Cookrew Cloud: You have used today's Cookrew Cloud model credit.", creditUsedUp},
		{"a reply that only talks about it", "The gateway says: You have used today’s Cookrew Cloud model credit.", ""},
		{"the refusal, then more words", creditAlone + "\nI will try again tomorrow.", ""},
		{"another 429", "API Error: Request rejected (429) · Cookrew Cloud: Too many requests to Cookrew Cloud in a minute. Wait a moment and try again.", ""},
		{"an ordinary reply", "Done. The game is in game.html.", ""},
		{"nothing", "", ""},
	} {
		if got := creditNotice(tc.text); got != tc.notice {
			t.Errorf("%s: notice %q, want %q", tc.name, got, tc.notice)
		}
	}
}

// A turn that ended on the credit refusal is a refused turn, whatever it said first; its card says the credit, not "too many requests".
func TestCreditRefusalFailsTheTurn(t *testing.T) {
	for _, text := range []string{creditTurn, creditAlone, "Working on it.\n" + creditEveryone} {
		reply := text
		f := m17TurnFailure(&reply, nil)
		if f == nil {
			t.Fatalf("not read as refused: %q", text)
		}
		if kind := m17RefusalKind(*f); kind != "credit" && kind != "credit-all" {
			t.Fatalf("kind %q for %q", kind, *f)
		}
		if !turnFailed(Activity{Reply: &reply}) {
			t.Fatalf("turnFailed misses %q", text)
		}
	}
	if kind := m17RefusalKind(creditAlone); m17RefusedCopy[kind] != creditUsedUp {
		t.Fatalf("copy %q", m17RefusedCopy[kind])
	}
	if kind := m17RefusalKind(creditEveryone); m17RefusedCopy[kind] != creditAllGiven {
		t.Fatalf("copy %q", m17RefusedCopy[kind])
	}
	// An ordinary rate limit keeps its own words; words after a refusal are a reply.
	if kind := m17RefusalKind("API Error: Request rejected (429) · Too many requests"); kind != "limit" {
		t.Fatalf("an ordinary 429 reads %q", kind)
	}
	reply := "Working on it.\n" + creditAlone + "\nI will try again tomorrow."
	if m17TurnFailure(&reply, nil) != nil {
		t.Fatal("a reply that went on after the refusal reads refused")
	}
	ok := "Done."
	if m17TurnFailure(&ok, nil) != nil || turnFailed(Activity{Reply: &ok}) {
		t.Fatal("an ordinary reply reads refused")
	}
}

// In the chat feed the reply keeps its words and folds as ever; the credit's line stands under it, outside the fold.
func TestChatReplySaysTheCreditUnderTheFold(t *testing.T) {
	s := &Store{}
	a := FleetAgent{ID: "t1", Name: "Apps Games"}
	long := strings.Repeat("A long line of the reply.\n", 9) + creditAlone
	replies := []chatReply{{text: long, at: 10}, {text: "Done. The game is in game.html.", at: 11}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Width(360).Children(func() {
			s.chatReplyBubbles(c, InkOf("ink", false), &FleetWorkspace{}, a, replies, 320, func() {})
		})
	}, 360, 900)
	settle(tt)
	shelfShot(tt, "credit-under-fold.png")
	if !hasPrefixText(tt, "Show all") {
		t.Fatalf("the long reply did not fold: %q", tt.Texts())
	}
	if n := countText(tt, creditUsedUp); n != 1 {
		t.Fatalf("the credit's line shows %d times, want once (under the refused reply only): %q", n, tt.Texts())
	}
}

func hasPrefixText(tt *ui.Tester, prefix string) bool {
	for _, text := range tt.Texts() {
		if strings.HasPrefix(text, prefix) {
			return true
		}
	}
	return false
}

func countText(tt *ui.Tester, want string) int {
	n := 0
	for _, text := range tt.Texts() {
		if text == want {
			n++
		}
	}
	return n
}
