package app

import (
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// WHY A TURN FAILED, in one sentence. The daemon reads the kind once, from the harness's own
// record (src/shared/claude-failure.ts), and this says it. A turn whose record does not say, a
// harness with no such record and an older machine are read by their first line, as before
// (m17TurnFailure). The day's Cookrew Cloud credit is told from the gateway's own sentence first:
// to the harness it is one more 429.

// failureCopyKeys are the kinds as m17RefusedCopy names them.
var failureCopyKeys = map[string]string{
	"too-long":   "too-long",
	"signed-out": "signed-out",
	"refused":    "request",
	"limit":      "usage",
	"busy":       "limit",
	"service":    "service",
	"connection": "reach",
}

const (
	failureTooLong   = "This conversation is too long to go on, and shortening it failed. Start a new agent for the next step."
	failureSignedOut = "Claude is signed out on this machine. Run /login in its terminal."
	failureUsage     = "Usage limit reached."
)

// failureKey is a failure's key in m17RefusedCopy, its line read when the kind does not say.
func failureKey(f *source.TurnFailure, line string) string {
	if credit := creditRefusalKind(line); credit != "" {
		return credit
	}
	if f != nil {
		if key := failureCopyKeys[f.Kind]; key != "" {
			return key
		}
	}
	return m17RefusalKind(line)
}

// failureWords is a failure as a person reads it: a usage limit with when it resets, on this clock.
func failureWords(f *source.TurnFailure, line string) string {
	key := failureKey(f, line)
	if key == "usage" && f.ResetsAt > 0 {
		if at := chatTime(f.ResetsAt); at.After(chatClock()) {
			return failureUsage + " It resets at " + chatStamp(at) + "."
		}
	}
	return m17RefusedCopy[key]
}

// turnFailureLine is the refusal an activity's last turn ended on, "" when it did not fail.
func turnFailureLine(a Activity) string {
	if a.Failure != nil {
		if a.Reply != nil {
			if line := lastLine(*a.Reply); line != "" {
				return line
			}
		}
		return failureWords(a.Failure, "")
	}
	if f := m17TurnFailure(a.Reply, a.Lines); f != nil {
		return *f
	}
	return ""
}

// failureOfActivity is an activity's failure; one told only by its line has the kind "unknown".
func failureOfActivity(a Activity) *source.TurnFailure {
	if a.Failure != nil || turnFailureLine(a) == "" {
		return a.Failure
	}
	return &source.TurnFailure{Kind: "unknown"}
}

// failureOfRecord is a recorded turn's failure, nil when it did not fail.
func failureOfRecord(r source.TurnRecord) *source.TurnFailure {
	if r.Outcome != "failed" || r.Failure != nil {
		return r.Failure
	}
	return &source.TurnFailure{Kind: "unknown"}
}

// replyNotice is what a reply's turn ended on, said under its words; "" for a turn that ended well.
func replyNotice(r chatReply) string {
	if r.failure == nil {
		return creditNotice(r.text)
	}
	return failureWords(r.failure, lastLine(strings.TrimSpace(r.text)))
}

// m17Why is a card's refusal: its key in m17RefusedCopy, and the sentence.
func (s *Store) m17Why(id, raw string) (key, words string) {
	var f *source.TurnFailure
	if act, ok := s.Activity[id]; ok {
		f = act.Failure
	} else if a := s.slipAgent(id); a != nil {
		f = a.Failure
	}
	return failureKey(f, raw), failureWords(f, raw)
}

// failedUnseen is an agent no longer watched whose last turn failed, until its person has read it:
// the app lets a resting agent go after a while, and its failure read as done from then on.
func (s *Store) failedUnseen(a FleetAgent) bool {
	return a.Phase == "offline" && (a.Failure != nil || s.m17Refused(a) != "") && s.slipUnreadOffline(a)
}

// tryAgainKeys are the failures a second try can cure by itself: not a limit, a sign-in, a refused
// request or a conversation that is full.
var tryAgainKeys = map[string]bool{"service": true, "reach": true, "limit": true}

// tryAgainWords is what Try again says to the agent.
const tryAgainWords = "Continue"

// chatCanTryAgain reports whether a's block offers Try again: its last turn failed on the service's
// side, and nothing will wake the agent by itself (its own schedule, a monitor, a subagent). Never
// over words waiting on its line, which the Enter would send along, and not for a room member,
// whose words go through the room.
func (s *Store) chatCanTryAgain(a FleetAgent) bool {
	if s.member != nil || a.Failure == nil || a.Phase != "replied" && a.Phase != "idle" && !s.failedUnseen(a) {
		return false
	}
	// Only for its own few seconds: nothing on this page clears the mark (card.go does, on the canvas).
	if sent, ok := s.sent[a.ID]; ok && time.Since(sent.at) < sentShown || runningCount(s.subsOf(a.ID)) > 0 || len(s.monsOf(a.ID)) > 0 {
		return false
	}
	if a.GoesOnAt != nil && (*a.GoesOnAt == 0 || chatTime(*a.GoesOnAt).After(chatClock())) {
		return false
	}
	line := a.Said
	if act := s.activityOf(a); act != nil {
		if act.PendingInput != nil && jsTrim(*act.PendingInput) != "" {
			return false
		}
		if said := turnFailureLine(*act); said != "" {
			line = said
		}
	}
	return tryAgainKeys[failureKey(a.Failure, line)]
}

// chatTryAgain asks the agent to go on, as its person would.
func (s *Store) chatTryAgain(a FleetAgent) {
	if !s.chatCanTryAgain(a) {
		return
	}
	s.sendWords(a.ID, tryAgainWords, func() {})
	s.wakeAfter(sentShown + 10*time.Millisecond) // it may have failed again by then: offer it again
	s.leaveToast(a.Name, tryAgainWords)
}
