package app

import (
	"cmp"
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A TURN'S STEPS ARE READ WHEN THEY ARE SHOWN. The chat shows a turn's steps folded, and three
// quarters of an opening were the words in that fold (shared/stream-light.ts), so a conversation
// is read light: every step's place and tool, no call's arguments or result, no thought's text.
// A fold opened, or the log, reads those turns whole and says so meanwhile. A machine that does
// not know `light` sends whole turns, and nothing here is asked.

// stepsLimit is how long one read of a turn's steps may take: 20 whole turns are 300 KB at p90,
// 14 s on the slowest line seen (22 KB/s).
const stepsLimit = 30 * time.Second

// turnShape is how far a turn had got.
type turnShape struct {
	end                             float64
	reply, calls, thoughts, results int
}

func (b *TraceBlock) shape() turnShape {
	return turnShape{b.EndedAt, len(b.Reply), len(b.Activity), len(b.Thoughts), max(b.Results, resultsOf(b.Activity))}
}

func resultsOf(calls []ToolCall) int {
	n := 0
	for _, c := range calls {
		if c.Result != "" {
			n++
		}
	}
	return n
}

// withSteps is a light turn with the words of its steps that known, the same turn read before,
// has: a turn that goes on keeps what was read of it, and is whole again when nothing is missing.
func withSteps(light, known TraceBlock) TraceBlock {
	out := light
	out.Activity = append([]ToolCall(nil), light.Activity...)
	out.Thoughts = append([]Thought(nil), light.Thoughts...)
	missing := known.Light || len(known.Activity) < len(out.Activity) || len(known.Thoughts) < len(out.Thoughts)
	for i := range out.Activity {
		if i >= len(known.Activity) || known.Activity[i].Tool != out.Activity[i].Tool {
			missing = true
			continue
		}
		call := &out.Activity[i]
		call.Args, call.Result = cmp.Or(known.Activity[i].Args, call.Args), cmp.Or(known.Activity[i].Result, call.Result)
	}
	for i := range out.Thoughts {
		if i >= len(known.Thoughts) || known.Thoughts[i].Calls != out.Thoughts[i].Calls {
			missing = true
			continue
		}
		// A light turn may name its last thought by its first line.
		if len(known.Thoughts[i].Text) > len(out.Thoughts[i].Text) {
			out.Thoughts[i].Text = known.Thoughts[i].Text
		}
	}
	out.read = known.read || !known.Light
	out.Light = missing || resultsOf(out.Activity) < light.Results
	return out
}

// nameOf is a turn's identity, held or only named by the index; "" when neither.
func (m *chatModel) nameOf(ordinal int) string {
	if b := m.loadedAt(ordinal); b != nil {
		return b.ID
	}
	return m.identityOf(ordinal)
}

// cursorOf is the page that is this one turn.
func (m *chatModel) cursorOf(ordinal int) source.Cursor {
	if id := m.nameOf(ordinal - 1); id != "" {
		return source.Cursor{After: id, Limit: 1}
	}
	if id := m.nameOf(ordinal + 1); id != "" && ordinal > 1 {
		return source.Cursor{Before: id, Limit: 1}
	}
	return source.Cursor{Limit: 1}
}

// stepsShown is whether a fold of this turn is open (chat.go · agentLeg's keys).
func (m *chatModel) stepsShown(b *TraceBlock) bool {
	for i := 0; i <= len(b.Added); i++ {
		if m.open[b.ID+"/"+itoa(i)] {
			return true
		}
	}
	return false
}

// readSteps reads the turns whose steps are shown and not here: in the chat the newest one with
// an open fold, in the log the page around the turn in view. One read at a time.
func (s *Store) readSteps(m *chatModel, log bool) {
	if m.stepsAsking || len(m.blocks) == 0 {
		return
	}
	unread := func(b *TraceBlock) bool { return b != nil && b.Light && !m.stepsFailed[b.ID] }
	if !log {
		for i := len(m.blocks) - 1; i >= 0; i-- {
			if b := &m.blocks[i]; unread(b) && m.stepsShown(b) {
				s.askSteps(m, m.cursorOf(b.Ordinal), []TraceBlock{*b})
				return
			}
		}
		return
	}
	half := traceWindow / 2
	at := m.blocks[len(m.blocks)-1].Ordinal - half + 1
	if m.hasActive {
		at = m.active
	}
	var want []TraceBlock
	near := false
	for i := range m.blocks {
		if b := &m.blocks[i]; unread(b) && b.Ordinal >= at-half && b.Ordinal < at+half {
			want = append(want, *b)
			near = near || b.Ordinal >= at-half/2
		}
	}
	if !near {
		return
	}
	first := want[0].Ordinal
	cur := m.cursorOf(first)
	if cur.Before != "" { // nothing names the turn before it: this one alone
		want = want[:1]
	} else {
		cur.Limit = want[len(want)-1].Ordinal - first + 1
	}
	s.askSteps(m, cur, want)
}

func (s *Store) askSteps(m *chatModel, cur source.Cursor, want []TraceBlock) {
	m.stepsAsking = true
	src, parent, id := s.src, s.ctx, m.id
	go func() {
		ctx, cancel := context.WithTimeout(parent, stepsLimit)
		defer cancel()
		raw, err := src.StreamBlocks(ctx, id, cur)
		var page blockPage
		if err == nil {
			err = json.Unmarshal(raw, &page)
		}
		s.update(func() {
			m.stepsAsking = false
			if err != nil {
				page = blockPage{}
			}
			m.takeSteps(page, want)
		})
	}()
}

// takeSteps puts the turns read whole in place. One that went on while it was read keeps where
// it is now, with the words that came; one the answer has not got says it could not be read.
func (m *chatModel) takeSteps(page blockPage, asked []TraceBlock) {
	came := map[string]bool{}
	for i, b := range page.Blocks {
		came[b.ID] = true
		held := m.loadedAt(b.Ordinal)
		if held == nil || held.ID != b.ID || !held.Light {
			continue
		}
		for _, a := range asked {
			if a.ID == b.ID && a.shape() != held.shape() {
				page.Blocks[i] = withSteps(*held, b)
			}
		}
	}
	for _, a := range asked {
		if !came[a.ID] {
			if m.stepsFailed == nil {
				m.stepsFailed = map[string]bool{}
			}
			m.stepsFailed[a.ID] = true
		}
	}
	if len(page.Blocks) > 0 {
		m.ingest(page)
	}
}

// stepsNote says that a turn's steps are on their way, or were not read and can be asked again.
// A turn at work whose steps were read once shows the new one bare for a moment, with no line that
// comes and goes over what is being read.
func (s *Store) stepsNote(c *ui.Context, k Ink, m *chatModel, b *TraceBlock, w float32) {
	if !b.Light {
		return
	}
	say := func(words string) ui.Element {
		return ui.Text(c, words).Font(Mono).FontSize(11).Italic().TextColor(k.Muted).Wrap().MaxWidth(w)
	}
	if id := b.ID; m.stepsFailed[id] {
		tapFeel(say("The steps could not be read. Press to read them again.").Key("steps-again-"+id).
			OnClick(func() { delete(m.stepsFailed, id) }), k.Ink, k.R(6))
		return
	}
	if !b.read {
		say("Reading the steps…")
	}
}
