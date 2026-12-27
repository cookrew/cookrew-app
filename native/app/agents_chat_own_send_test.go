package app

import (
	"testing"
	"time"
)

// The person says something on the chat page while reading older turns: the feed goes to its
// end, where their words stand, and no new-message pill stands over them. It stayed where it
// was, the words under the pill (QA F04-6).
func TestSayingSomethingTakesTheFeedToItsEnd(t *testing.T) {
	for _, words := range []string{"ship the Mac one first", "@Reviewer look at the diff again"} {
		t.Run(words, func(t *testing.T) {
			s, _, tt, pump, cancel := looseStore(t)
			defer cancel()
			tt.SetSize(1180, 420)
			settle(tt)
			sc := &s.chatScroll
			if sc.MaxY < 300 {
				t.Fatalf("the feed does not scroll at this height: its end is %v", sc.MaxY)
			}
			// Reading older turns: a touchpad's steps up from the end.
			for range 60 {
				tt.Scroll(700, 160, 0, -8)
				tt.Frame()
			}
			settle(tt)
			if sc.Y > sc.MaxY-200 {
				t.Fatalf("60 steps up: the feed stands at %v of %v", sc.Y, sc.MaxY)
			}
			*s.promptDraft("") = words
			tt.Frame()
			s.promptSubmit("", s.promptRows())
			settle(tt)
			if sc.Y < sc.MaxY-1 {
				t.Fatalf("the person spoke: the feed stands at %v, its end is %v", sc.Y, sc.MaxY)
			}
			if words[0] != '@' {
				// The words wait at the feed's foot: it follows them there.
				pump("the words waiting", func() bool { return len(s.loose.words) == 1 })
				settle(tt)
				if sc.Y < sc.MaxY-1 {
					t.Fatalf("the words came: the feed stands at %v, its end is %v", sc.Y, sc.MaxY)
				}
			}
			if n := len(s.chatNewIds); n != 0 {
				t.Fatalf("%d new messages are told of over the person's own words", n)
			}
			if _, ok := tt.Find("1 new message. Jump to latest"); ok {
				t.Fatal("the new-message pill stands over the person's own words")
			}
		})
	}
}

// On every way in: the reader of older turns who says something stands at the feed's end.
func TestSayingSomethingTakesTheFeedToItsEndOnEverySource(t *testing.T) {
	asShipped(t)
	onEverySource(t, firstWindowW, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		tt.SetSize(sw.w, 420)
		sw.settle()
		sc := &s.chatScroll
		if sc.MaxY < 300 {
			t.Fatalf("the feed does not scroll at this height: its end is %v", sc.MaxY)
		}
		for range 60 {
			tt.Scroll(float32(sw.w)/2, 200, 0, -8)
			tt.Frame()
		}
		sw.settle()
		if sc.Y > sc.MaxY-200 {
			t.Fatalf("60 steps up: the feed stands at %v of %v", sc.Y, sc.MaxY)
		}
		*s.promptDraft("") = "ship the Mac one first"
		tt.Frame()
		s.promptSubmit("", s.promptRows())
		sw.settle()
		tt.Advance(time.Second) // a glide to the end, where motion is not reduced
		sw.settle()
		if sc.Y < sc.MaxY-1 {
			t.Fatalf("the person spoke: the feed stands at %v, its end is %v", sc.Y, sc.MaxY)
		}
		if _, ok := tt.Find("1 new message. Jump to latest"); ok {
			t.Fatal("the new-message pill stands over the person's own words")
		}
	})
}

// A bare Enter says nothing: the reader of older turns stays where they read.
func TestABareEnterLeavesTheReaderOfOlderTurns(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	tt.SetSize(1180, 420)
	settle(tt)
	sc := &s.chatScroll
	for range 60 {
		tt.Scroll(700, 160, 0, -8)
		tt.Frame()
	}
	settle(tt)
	at := sc.Y
	*s.promptDraft("") = "  "
	s.promptSubmit("", s.promptRows())
	settle(tt)
	if sc.Y != at {
		t.Fatalf("a bare Enter moved the feed from %v to %v", at, sc.Y)
	}
}
