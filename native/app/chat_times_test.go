package app

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func TestChatTimesReadAsAnIMsDo(t *testing.T) {
	zone := time.FixedZone("here", 8*3600)
	now := time.Date(2026, 12, 23, 14, 30, 0, 0, zone)
	chatClock = func() time.Time { return now }
	defer func() { chatClock = time.Now }()
	ms := func(y int, m time.Month, d, h, min int) float64 {
		return float64(time.Date(y, m, d, h, min, 0, 0, zone).UnixMilli())
	}
	today := ms(2026, 12, 23, 14, 0)
	for _, x := range []struct{ got, want string }{
		{chatWhen(0, today), ""},
		{chatWhen(ms(2026, 12, 23, 14, 30), today), "now"},
		{chatWhen(ms(2026, 12, 23, 14, 27), today), "3m"},
		{chatWhen(ms(2026, 12, 23, 9, 5), today), "09:05"},
		{chatWhen(ms(2026, 12, 22, 23, 59), today), "Dec 22 23:59"},
		{chatWhen(ms(2025, 12, 23, 14, 0), ms(2025, 12, 23, 8, 0)), "14:00"},
		{chatDayLine(0, ms(2026, 12, 23, 9, 0)), ""},
		{chatDayLine(0, ms(2026, 12, 22, 9, 0)), "Yesterday"},
		{chatDayLine(ms(2026, 12, 22, 9, 0), ms(2026, 12, 22, 23, 0)), ""},
		{chatDayLine(ms(2026, 12, 22, 23, 0), ms(2026, 12, 23, 0, 5)), "Today"},
		{chatDayLine(ms(2026, 12, 20, 9, 0), ms(2026, 12, 21, 9, 0)), "Mon, Dec 21"},
		{chatSpan(ms(2026, 12, 23, 14, 2), ms(2026, 12, 23, 14, 5)), "14:02 – 14:05 · 3 min"},
		{chatSpan(ms(2026, 12, 22, 23, 50), ms(2026, 12, 23, 1, 0)), "Dec 22 23:50 – Dec 23 01:00 · 1h 10m"},
		{chatSpan(0, ms(2026, 12, 22, 9, 0)), "Yesterday 09:00"},
		{chatTurnLine(0, ms(2026, 12, 22, 9, 0)), "Yesterday 09:00"},
		{chatTurnLine(ms(2026, 12, 23, 9, 0), ms(2026, 12, 23, 9, 3)), ""},
		{chatTurnLine(ms(2026, 12, 23, 9, 0), ms(2026, 12, 23, 9, 30)), "09:30"},
		{chatTurnLine(ms(2026, 12, 22, 23, 59), ms(2026, 12, 23, 0, 1)), "Today 00:01"},
	} {
		if x.got != x.want {
			t.Errorf("got %q, want %q", x.got, x.want)
		}
	}
}

// The feed on a phone: a line where the day changes, a time by each name, and one under each reply
// but the block's newest, whose time is at the name.
func TestTheFeedSaysWhenEachWasSaid(t *testing.T) {
	s, tt, cancel := slipsStore(t)
	defer cancel()
	now := time.Now()
	noon := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 0, now.Location())
	chatClock = func() time.Time { return noon }
	defer func() { chatClock = time.Now }()
	ms := func(d time.Duration) float64 { return float64(noon.Add(d).UnixMilli()) }
	a := chatAgentNamed(t, s, "Checker")
	for i := range s.Machines[0].Snapshot.Workspaces {
		ws := &s.Machines[0].Snapshot.Workspaces[i]
		for j := range ws.Agents {
			at := ms(-26 * time.Hour)
			if ws.Agents[j].ID == a.ID {
				at = ms(-3 * time.Minute)
			}
			ws.Agents[j].PhaseSince = &at
		}
	}
	for id, act := range s.Activity {
		old := ms(-26 * time.Hour)
		act.TurnStartedAt = &old
		if id == a.ID {
			act.TurnStartedAt = nil
		}
		s.Activity[id] = act
	}
	s.slipTurns(a)
	h := s.slips.hist[a.ID]
	act := s.activityOf(a)
	if act != nil {
		h.at = fmt.Sprint(act.TurnCount, act.Phase, s.slipSince(a))
	} else {
		h.at = a.Phase
	}
	delete(s.slips.heard, a.ID)
	h.records = []source.TurnRecord{
		{Index: 1, UUID: "u1", Prompt: "Check every link", Reply: "All twelve resolve.", StartedAt: ms(-2 * time.Hour), EndedAt: ms(-90 * time.Minute), Final: true},
		{Index: 2, UUID: "u2", Prompt: "<task-notification>done</task-notification>", Reply: "The phone page renders too.", StartedAt: ms(-5 * time.Minute), EndedAt: ms(-3 * time.Minute), Final: true},
	}
	tt.SetSize(390, 1100)
	atRest(t, s, tt)
	if dir := os.Getenv("PHONE_SHOT"); dir != "" {
		writePNG(t, filepath.Join(dir, "feed-times.png"), tt.Image())
	}
	for _, want := range []string{"Yesterday", "Today", "10:00", "3m", "10:30", "The phone page renders too."} {
		if !tt.HasText(want) {
			t.Errorf("no %q in %q", want, tt.Texts())
		}
	}
}
