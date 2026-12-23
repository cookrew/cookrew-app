package app

import (
	"strings"
	"testing"
	"unicode/utf16"
)

func TestSentenceAt(t *testing.T) {
	at := func(text, in string) int { return len(utf16.Encode([]rune(text[:strings.Index(text, in)]))) }
	for _, c := range []struct{ text, in, want string }{
		{"Shipped 0.8.260 to dev. See native/app/chat.go for it. Done!", "0.8", "Shipped 0.8.260 to dev."},
		{"Shipped 0.8.260 to dev. See native/app/chat.go for it. Done!", "chat", "See native/app/chat.go for it."},
		{"Shipped 0.8.260 to dev. See native/app/chat.go for it. Done!", "one!", "Done!"},
		{"已经修好了。你要不要看一下？可以！", "看", "你要不要看一下？"},
		{"😀 好的。第二句", "二", "第二句"},
		{"他说“可以。”然后走了。", "可", "他说“可以。”"},
		{"Plan:\n- first thing\n2. second one. More", "first", "first thing"},
		{"Plan:\n- first thing\n2. second one. More", "second", "second one."},
		{"Plan:\n- first thing\n2. second one. More", "Plan", "Plan:"},
		{"a\n\n\nb", "b", "b"},
		{"use e.g. tmux here", "tmux", "use e.g. tmux here"},
	} {
		from, to := sentenceAt(c.text, at(c.text, c.in))
		if got := string(utf16.Decode(utf16.Encode([]rune(c.text))[from:to])); got != c.want {
			t.Errorf("%q at %q: %q, want %q", c.text, c.in, got, c.want)
		}
	}
	if from, to := sentenceAt(" \n ", 1); from != to {
		t.Errorf("no words gave %d..%d", from, to)
	}
	if from, to := sentenceAt("one. two", 99); to-from != 3 {
		t.Errorf("past the end gave %d..%d, want the last sentence", from, to)
	}
}

func TestQuotedSay(t *testing.T) {
	q := sayQuoteOf("it is\n  “done” now")
	if got, want := quotedSay(q, "why?"), "Re: “it is ‘done’ now” — why?"; got != want {
		t.Fatalf("%q, want %q", got, want)
	}
	if got := saidQuote.ReplaceAllString(quotedSay(q, "why?"), ""); got != "why?" {
		t.Fatalf("the quote does not come off: %q", got)
	}
	if n := len([]rune(sayQuoteOf(strings.Repeat("长", 900)))); n != sayQuoteMost+1 {
		t.Fatalf("a long quote is %d runes", n)
	}
	// The words alone, read off the line after the send, are this app's own keys, late.
	if !lateSent(liveLine{sent: quotedSay(q, "why?")}, "why") {
		t.Fatal("the words of a quoted send read late came back to the box")
	}
}
