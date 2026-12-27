package app

import (
	"math"
	"strings"
	"unicode/utf16"
)

// A turn as the chat look reads it: src/renderer/src/chat-fold.ts, ported. A
// tool call's and a thought's `at` are offsets into the reply in UTF-16 units,
// as the TS's strings counted them.

type ToolCall struct {
	Tool   string   `json:"tool"`
	Args   string   `json:"args"`
	Result string   `json:"result"`
	At     *float64 `json:"at,omitempty"`
}

type Thought struct {
	At    float64 `json:"at"`
	Calls int     `json:"calls"`
	Text  string  `json:"text"`
}

type AddedPrompt struct {
	At       float64 `json:"at"`
	Calls    int     `json:"calls"`
	Thoughts int     `json:"thoughts"`
	Text     string  `json:"text"`
	Command  bool    `json:"command,omitempty"`
	Output   *string `json:"output,omitempty"`
}

// TraceBlock is a turn of a transcript (shared/trace-blocks.ts), as the stream serves it.
type TraceBlock struct {
	ID        string        `json:"id"`
	Ordinal   int           `json:"ordinal"`
	Prompt    string        `json:"prompt"`
	Reply     string        `json:"reply"`
	Activity  []ToolCall    `json:"activity"`
	Thoughts  []Thought     `json:"thoughts,omitempty"`
	Added     []AddedPrompt `json:"added,omitempty"`
	Queued    []string      `json:"queued,omitempty"`
	Lead      []AddedPrompt `json:"lead,omitempty"`
	StartedAt float64       `json:"startedAt"`
	EndedAt   float64       `json:"endedAt"`
	Final     *bool         `json:"final,omitempty"`
	// The session file it is in, and Claude Code's own pasted images (pictures.go).
	File   string       `json:"file,omitempty"`
	Images []TraceImage `json:"images,omitempty"`
	// The words of its steps were left out (chat_steps.go), and how many calls have a result.
	Light   bool `json:"light,omitempty"`
	Results int  `json:"results,omitempty"`
	read    bool // its steps were read once: what is missing is what came since
	cut     bool // a seed whose prompt is only its start (chat_seed.go): not to be held
}

type ChatStep struct {
	Kind string    `json:"kind"` // thought said tool
	Text string    `json:"text,omitempty"`
	Call *ToolCall `json:"call,omitempty"`
}

type ChatFold struct {
	Steps    []ChatStep `json:"steps"`
	Answer   string     `json:"answer"`
	After    []ChatStep `json:"after,omitempty"`
	Thoughts int        `json:"thoughts"`
	Tools    int        `json:"tools"`
}

type ChatLeg struct {
	Words   *string `json:"words"`
	Command *struct {
		Output *string `json:"output,omitempty"`
	} `json:"command,omitempty"`
	Fold ChatFold `json:"fold"`
}

type u16 []uint16

func u16Of(s string) u16 { return utf16.Encode([]rune(s)) }

func (u u16) slice(from, to int) string {
	from, to = max(0, min(from, len(u))), max(0, min(to, len(u)))
	if from >= to {
		return ""
	}
	return string(utf16.Decode(u[from:to]))
}

type foldable struct {
	reply    string
	activity []ToolCall
	thoughts []Thought
	final    bool
}

// ChatFoldOf is chat-fold.ts · chatFoldOf.
func chatFoldOf(b foldable) ChatFold {
	reply := u16Of(b.reply)
	n := float64(len(reply))
	clamp := func(at *float64) float64 {
		v := 0.0
		if at != nil {
			v = *at
		}
		return math.Max(0, math.Min(n, v))
	}
	type marked struct {
		at   float64
		step ChatStep
	}
	var steps []marked
	t := 0
	upTo := func(calls float64) {
		for ; t < len(b.thoughts) && float64(b.thoughts[t].Calls) <= calls; t++ {
			at := b.thoughts[t].At
			steps = append(steps, marked{clamp(&at), ChatStep{Kind: "thought", Text: b.thoughts[t].Text}})
		}
	}
	for i := range b.activity {
		upTo(float64(i))
		call := b.activity[i]
		steps = append(steps, marked{clamp(call.At), ChatStep{Kind: "tool", Call: &call}})
	}
	upTo(math.Inf(1))
	fold := ChatFold{Steps: []ChatStep{}, Thoughts: len(b.thoughts), Tools: len(b.activity)}
	if len(steps) == 0 {
		fold.Answer = jsTrim(b.reply)
		fold.Thoughts, fold.Tools = 0, 0
		return fold
	}
	cursor := 0.0
	for _, m := range steps {
		if m.at > cursor {
			if said := jsTrim(reply.slice(jsIndex(cursor), jsIndex(m.at))); said != "" {
				fold.Steps = append(fold.Steps, ChatStep{Kind: "said", Text: said})
			}
			cursor = m.at
		}
		fold.Steps = append(fold.Steps, m.step)
	}
	fold.Answer = jsTrim(reply.slice(jsIndex(cursor), len(reply)))
	if fold.Answer != "" {
		return fold
	}
	cut := false
	for _, c := range b.activity {
		if c.At != nil && *c.At > n {
			cut = true
		}
	}
	for _, th := range b.thoughts {
		if th.At > n {
			cut = true
		}
	}
	if cut || !b.final {
		return fold
	}
	last := -1
	for i := len(fold.Steps) - 1; i >= 0; i-- {
		if fold.Steps[i].Kind == "said" {
			last = i
			break
		}
	}
	if last < 0 {
		return fold
	}
	said := fold.Steps[last]
	after := fold.Steps[last+1:]
	fold.Steps = fold.Steps[:last]
	fold.Answer = said.Text
	if len(after) > 0 {
		fold.After = after
	}
	return fold
}

// jsIndex is a JS string index from a number: slice truncates toward zero.
func jsIndex(v float64) int { return int(v) }

type place struct {
	at              float64
	calls, thoughts int
}

func stretchOf(b foldable, from, to place) foldable {
	reply := u16Of(b.reply)
	out := foldable{reply: reply.slice(jsIndex(from.at), jsIndex(to.at))}
	for _, c := range b.activity[min(from.calls, len(b.activity)):min(max(to.calls, from.calls), len(b.activity))] {
		if c.At != nil {
			at := *c.At - from.at
			c.At = &at
		}
		out.activity = append(out.activity, c)
	}
	for _, t := range b.thoughts[min(from.thoughts, len(b.thoughts)):min(max(to.thoughts, from.thoughts), len(b.thoughts))] {
		t.At -= from.at
		t.Calls -= from.calls
		out.thoughts = append(out.thoughts, t)
	}
	return out
}

// ChatLegsOf is chat-fold.ts · chatLegsOf: the turn cut where words were added while it worked.
func ChatLegsOf(b TraceBlock) []ChatLeg {
	final := b.Final != nil && *b.Final
	whole := foldable{reply: b.Reply, activity: b.Activity, thoughts: b.Thoughts, final: final}
	if len(b.Added) == 0 {
		return []ChatLeg{{Fold: chatFoldOf(whole)}}
	}
	end := place{float64(len(u16Of(b.Reply))), len(b.Activity), len(b.Thoughts)}
	starts := []place{{}}
	for _, a := range b.Added {
		starts = append(starts, place{a.At, a.Calls, a.Thoughts})
	}
	legs := make([]ChatLeg, len(starts))
	for i, from := range starts {
		to := end
		if i < len(b.Added) {
			to = starts[i+1]
		}
		s := stretchOf(whole, from, to)
		s.final = i == len(starts)-1 && final
		leg := ChatLeg{Fold: chatFoldOf(s)}
		if i > 0 {
			a := b.Added[i-1]
			leg.Words = ptr(a.Text)
			if a.Command {
				leg.Command = &struct {
					Output *string `json:"output,omitempty"`
				}{a.Output}
			}
		}
		legs[i] = leg
	}
	return legs
}

// ChatFoldLabel is chat-fold.ts · chatFoldLabel.
func ChatFoldLabel(thoughts, tools int) string {
	var parts []string
	if thoughts > 0 {
		parts = append(parts, "Thought")
	}
	if tools == 1 {
		parts = append(parts, "1 tool call")
	} else if tools > 1 {
		parts = append(parts, itoa(tools)+" tool calls")
	}
	if len(parts) == 0 {
		return "Worked"
	}
	return strings.Join(parts, " · ")
}

// LatestStepLine is chat-fold.ts · latestStepLine.
func LatestStepLine(steps []ChatStep) string {
	if len(steps) == 0 {
		return ""
	}
	last := steps[len(steps)-1]
	if last.Kind == "tool" {
		if last.Call.Args != "" {
			return last.Call.Tool + " · " + last.Call.Args
		}
		return last.Call.Tool
	}
	for _, l := range strings.Split(last.Text, "\n") {
		if jsTrim(l) != "" {
			return jsTrim(l)
		}
	}
	return ""
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	if neg {
		b = append([]byte{'-'}, b...)
	}
	return string(b)
}
