package app

import (
	"fmt"
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// WHEN A MESSAGE WAS SAID (owner 2026-12-23), as an IM says it: one quiet time a block by the
// agent's name, one under each earlier reply of the same block, a line where the day changes, and
// the exact span under a bubble that is opened. The times are the harness's own (its session file,
// kept in the turn records), so an old conversation has them too.

// chatClock is now, in tests another moment.
var chatClock = time.Now

// chatTimeGap is how long a full view's turns are apart before the next says its time again.
const chatTimeGap = 5 * time.Minute

func chatTime(ms float64) time.Time { return time.UnixMilli(int64(ms)).In(chatClock().Location()) }

func sameDay(a, b time.Time) bool { return a.Year() == b.Year() && a.YearDay() == b.YearDay() }

// chatWhen is a message's time in few letters: now, 4m, then 14:05, with its day when that is not
// the day beside (the day line's, over the block). "" when unknown.
func chatWhen(ms, beside float64) string {
	if ms <= 0 {
		return ""
	}
	now, at := chatClock(), chatTime(ms)
	if beside <= 0 {
		beside = float64(now.UnixMilli())
	}
	switch age := now.Sub(at); {
	case age < time.Minute:
		return "now"
	case age < time.Hour:
		return fmt.Sprintf("%dm", int(age.Minutes()))
	case sameDay(chatTime(beside), at):
		return at.Format("15:04")
	}
	return at.Format("Jan 2 15:04")
}

// chatDay names a day: Today, Yesterday, Mon, Dec 21.
func chatDay(at time.Time) string {
	now := chatClock()
	switch {
	case sameDay(now, at):
		return "Today"
	case sameDay(now.AddDate(0, 0, -1), at):
		return "Yesterday"
	case now.Year() == at.Year():
		return at.Format("Mon, Jan 2")
	}
	return at.Format("Jan 2, 2006")
}

// chatDayLine is the line over a message whose day is not the one before it: "" for the same day,
// and for the feed's first when that is today.
func chatDayLine(before, ms float64) string {
	if ms <= 0 {
		return ""
	}
	at := chatTime(ms)
	if before > 0 && sameDay(chatTime(before), at) || before <= 0 && sameDay(chatClock(), at) {
		return ""
	}
	return chatDay(at)
}

// chatSpan is a turn whole: when it began and ended, and how long it took.
func chatSpan(from, to float64) string {
	if to <= 0 {
		return ""
	}
	end := chatTime(to)
	day := ""
	if !sameDay(chatClock(), end) {
		day = chatDay(end) + " "
	}
	if from <= 0 || from > to {
		return day + end.Format("15:04")
	}
	start := chatTime(from)
	if !sameDay(start, end) {
		return start.Format("Jan 2 15:04") + " – " + end.Format("Jan 2 15:04") + " · " + chatTook(to-from)
	}
	if start.Format("15:04") == end.Format("15:04") {
		return day + end.Format("15:04") + " · " + chatTook(to-from)
	}
	return day + start.Format("15:04") + " – " + end.Format("15:04") + " · " + chatTook(to-from)
}

func chatTook(ms float64) string {
	s := int(math.Round(ms / 1000))
	switch {
	case s < 60:
		return fmt.Sprintf("%ds", max(1, s))
	case s < 3600:
		return fmt.Sprintf("%d min", s/60)
	}
	return fmt.Sprintf("%dh %02dm", s/3600, s%3600/60)
}

// chatTurnLine is the line over a full view's turn: its time where the talk paused, with the day
// where that changed. before is when the turn above ended, 0 for the first.
func chatTurnLine(before, ms float64) string {
	if ms <= 0 {
		return ""
	}
	at := chatTime(ms)
	if before > 0 && sameDay(chatTime(before), at) {
		if ms-before < float64(chatTimeGap.Milliseconds()) {
			return ""
		}
		return at.Format("15:04")
	}
	if before <= 0 && sameDay(chatClock(), at) {
		return at.Format("15:04")
	}
	return chatDay(at) + " " + at.Format("15:04")
}

// chatAtOf is when an agent's block was last said: its newest reply once it rests, else since when
// it has been in this state.
func (s *Store) chatAtOf(a FleetAgent) float64 {
	if a.Phase != "thinking" && a.Phase != "waiting" {
		if r := s.latestChatReply(a); r != nil && r.EndedAt > 0 {
			return r.EndedAt
		}
	}
	return s.slipSince(a)
}

func chatTimeText(c *ui.Context, k Ink, words string) ui.Element {
	return ui.Text(c, words).Font(k.metaFace()).FontSize(11).TextColor(k.Muted).NoWrap()
}

// chatTimeRule is a time or a day in the middle of its row.
func chatTimeRule(c *ui.Context, k Ink, key, words string) ui.Element {
	return ui.Row(c.Key(key)).FillWidth().Justify(ui.Center).Padding(4, 0).Children(func() { chatTimeText(c, k, words) })
}

// chatTurnEnd is when a finished turn's reply came and how long it took, under its words.
func (s *Store) chatTurnEnd(c *ui.Context, k Ink, b TraceBlock) {
	if b.Final == nil || !*b.Final || b.EndedAt <= 0 || b.Reply == "" {
		return
	}
	words := chatTime(b.EndedAt).Format("15:04")
	if b.StartedAt > 0 && b.EndedAt > b.StartedAt {
		words += " · " + chatTook(b.EndedAt-b.StartedAt)
	}
	left := float32(12)
	if s.geo().replyFace {
		left += 30 + 8 // under the bubble, past the face
	}
	ui.Row(c.Key("turn-end")).Padding(0, 0, 6, left).Children(func() { chatTimeText(c, k, words) })
}
