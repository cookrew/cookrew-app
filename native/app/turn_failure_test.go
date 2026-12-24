package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func TestFailureWords(t *testing.T) {
	old := chatClock
	defer func() { chatClock = old }()
	now := time.Date(2026, 12, 25, 9, 0, 0, 0, time.UTC)
	chatClock = func() time.Time { return now }
	at := func(d time.Duration) float64 { return float64(now.Add(d).UnixMilli()) }
	for _, tc := range []struct {
		name, line, want string
		f                *source.TurnFailure
	}{
		{"a full conversation", "Prompt is too long", failureTooLong, &source.TurnFailure{Kind: "too-long"}},
		{"signed out", "Please run /login", failureSignedOut, &source.TurnFailure{Kind: "signed-out"}},
		{"a limit, with its time", "You've hit your limit", "Usage limit reached. It resets at 14:30.", &source.TurnFailure{Kind: "limit", ResetsAt: at(5*time.Hour + 30*time.Minute)}},
		{"a limit days away", "You've hit your limit", "Usage limit reached. It resets at Dec 27 09:00.", &source.TurnFailure{Kind: "limit", ResetsAt: at(48 * time.Hour)}},
		{"a limit whose time is past", "You've hit your limit", failureUsage, &source.TurnFailure{Kind: "limit", ResetsAt: at(-time.Hour)}},
		{"not said: the line's status", "API Error: 503 try later", m17RefusedCopy["service"], &source.TurnFailure{Kind: "unknown"}},
		{"a kind of a newer machine", "API Error: 400 bad", m17RefusedCopy["request"], &source.TurnFailure{Kind: "something-new"}},
		{"the day's credit is no plain 429", creditAlone, creditUsedUp, &source.TurnFailure{Kind: "busy"}},
	} {
		if got := failureWords(tc.f, tc.line); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// The turn is failed by the daemon's word, though its first line is none the app knows, and by its line without one.
func TestActivityFailure(t *testing.T) {
	var a Activity
	if err := json.Unmarshal([]byte(`{"phase":"replied","reply":"Prompt is too long","failure":{"kind":"too-long"}}`), &a); err != nil {
		t.Fatal(err)
	}
	if turnFailureLine(a) != "Prompt is too long" || failureOfActivity(a).Kind != "too-long" {
		t.Errorf("line %q, failure %+v", turnFailureLine(a), failureOfActivity(a))
	}
	a.Failure = nil
	if turnFailureLine(a) != "" || failureOfActivity(a) != nil {
		t.Error("an ordinary reply reads as failed")
	}
	refused := "API Error: 500 made up"
	if f := failureOfActivity(Activity{Reply: &refused}); f == nil || f.Kind != "unknown" {
		t.Errorf("an older machine's refusal: %+v", f)
	}
	known := Activity{Phase: "replied", Reply: &refused, Failure: &source.TurnFailure{Kind: "service"}}
	if out := MergeActivity(&known, Activity{Mirrorless: true, Agent: true, Phase: "thinking"}); out.Failure != nil {
		t.Error("the next turn still says why the last one failed")
	}
}

func TestReplyNotice(t *testing.T) {
	failed := failureOfRecord(source.TurnRecord{Outcome: "failed", Failure: &source.TurnFailure{Kind: "connection"}})
	if got := replyNotice(chatReply{text: "Looking.\n\nAPI Error: made up", failure: failed}); got != m17RefusedCopy["reach"] {
		t.Errorf("notice %q", got)
	}
	if got := replyNotice(chatReply{text: "Done.", failure: failureOfRecord(source.TurnRecord{Outcome: "interrupted"})}); got != "" {
		t.Errorf("a stopped turn says %q", got)
	}
}
