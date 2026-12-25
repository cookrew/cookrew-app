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

// Try again stands on a turn the service failed, sends Continue once, and is not offered when the
// agent will go on by itself or another try cannot help.
func TestTryAgain(t *testing.T) {
	sorbetOn(t)
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	tt.SetSize(1180, 1040) // its block stands over the waiting one, whose question is in the feed (chat_question.go)
	id := chatAgentNamed(t, s, "Checker").ID
	fail := func(f *source.TurnFailure, goesOn *float64, line string) FleetAgent {
		for i := range s.openWorkspace().Agents {
			a := &s.openWorkspace().Agents[i]
			if a.ID == id {
				a.Phase, a.Failure, a.GoesOnAt = "replied", f, goesOn
			}
		}
		s.Activity[id] = Activity{TerminalID: id, Agent: true, Phase: "replied", Reply: &line, Failure: f, ReplyStartedAt: float64(time.Now().UnixMilli())}
		tt.Frame()
		tt.Frame()
		return *s.slipAgent(id)
	}
	soon, none := float64(time.Now().Add(time.Hour).UnixMilli()), 0.0
	for _, tc := range []struct {
		name   string
		kind   string
		goesOn *float64
		want   bool
	}{
		{"the service", "service", nil, true},
		{"the line", "connection", nil, true},
		{"its own wake-up is coming", "service", &soon, false},
		{"its schedule goes on", "service", &none, false},
		{"a full conversation", "too-long", nil, false},
		{"a usage limit", "limit", nil, false},
		{"signed out", "signed-out", nil, false},
	} {
		if got := s.chatCanTryAgain(fail(&source.TurnFailure{Kind: tc.kind}, tc.goesOn, "API Error: made up")); got != tc.want {
			t.Errorf("%s: offered %v, want %v", tc.name, got, tc.want)
		}
	}
	// Let go by the app and not read yet, it is still failed and can still be tried again; read, it rests.
	a := fail(&source.TurnFailure{Kind: "service"}, nil, "API Error: made up")
	away := a
	away.Phase = "offline"
	if status, _ := s.chatBlockStatus(away); status != "failed" || s.benchStatus(away) != "failed" || !s.chatCanTryAgain(away) {
		t.Errorf("unwatched: block %q, bench %q, try again %v", status, s.benchStatus(away), s.chatCanTryAgain(away))
	}
	s.slips.read = map[string]bool{id: true}
	if s.statusOf(away) == "failed" || s.chatCanTryAgain(away) {
		t.Error("read, it still asks")
	}
	s.slips.read = nil
	shot(t, tt, "failed-block.png")
	if err := tt.Click("Try again: " + a.Name); err != nil {
		t.Fatalf("no Try again: %v\n%q", err, tt.Texts())
	}
	if sent, ok := s.sent[id]; !ok || sent.text != tryAgainWords {
		t.Fatalf("sent %+v", s.sent[id])
	}
	if s.chatCanTryAgain(*s.slipAgent(id)) {
		t.Error("offered again while the first goes")
	}
	// It failed again, or a message sent from here failed: offered, though the mark of the send still stands.
	s.sent[id] = sentReply{text: tryAgainWords, at: time.Now().Add(-sentShown)}
	if !s.chatCanTryAgain(fail(&source.TurnFailure{Kind: "service"}, nil, "API Error: made up")) {
		t.Error("not offered after a send that failed")
	}
}
