package source

import (
	"encoding/json"
	"maps"
	"slices"
	"strconv"
)

// The live tail as what it gained (shared/stream-grown.ts): the machine sends the newest turn whole
// once, then what it gained since. Put together here, whoever follows is given whole turns, as from
// a machine that sends nothing else.

// heldTail is the newest turn as this viewer holds it. Its fields are the machine's own, unread.
type heldTail struct {
	block              map[string]json.RawMessage
	id, reply          string
	activity, thoughts []json.RawMessage
	ordinal            json.RawMessage
}

type grownFrame struct {
	ID       string                     `json:"id"`
	Final    bool                       `json:"final"`
	Total    int                        `json:"total"`
	Reply    string                     `json:"reply"`
	Activity []json.RawMessage          `json:"activity"`
	Thoughts []json.RawMessage          `json:"thoughts"`
	Steps    map[string]json.RawMessage `json:"steps"`
	Set      map[string]json.RawMessage `json:"set"`
	Unset    []string                   `json:"unset"`
	Holds    struct {
		Reply    int `json:"reply"`
		Activity int `json:"activity"`
		Thoughts int `json:"thoughts"`
	} `json:"holds"`
}

// heldOf is what a whole frame leaves held; nil when it names no turn.
func heldOf(raw json.RawMessage) *heldTail {
	var tail struct {
		Block   map[string]json.RawMessage `json:"block"`
		Ordinal json.RawMessage            `json:"ordinal"`
	}
	if json.Unmarshal(raw, &tail) != nil || tail.Block == nil {
		return nil
	}
	h := &heldTail{block: tail.Block, ordinal: tail.Ordinal}
	for name, into := range map[string]any{"id": &h.id, "reply": &h.reply, "activity": &h.activity, "thoughts": &h.thoughts} {
		if field, ok := tail.Block[name]; ok && json.Unmarshal(field, into) != nil {
			return nil
		}
	}
	return h
}

// grown is the turn held with what a frame says it gained, and that turn as a whole frame. False:
// the frame is about something this viewer does not hold.
func (h *heldTail) grown(raw json.RawMessage) (*heldTail, json.RawMessage, bool) {
	var f grownFrame
	if h == nil || json.Unmarshal(raw, &f) != nil || f.ID != h.id {
		return nil, nil, false
	}
	next := &heldTail{id: h.id, ordinal: h.ordinal, block: maps.Clone(h.block),
		reply:    h.reply + f.Reply,
		activity: append(slices.Clone(h.activity), f.Activity...),
		thoughts: append(slices.Clone(h.thoughts), f.Thoughts...),
	}
	for place, step := range f.Steps {
		i, err := strconv.Atoi(place)
		if err != nil || i < 0 || i >= len(next.activity) {
			return nil, nil, false
		}
		next.activity[i] = step
	}
	if utf16Len(next.reply) != f.Holds.Reply || len(next.activity) != f.Holds.Activity || len(next.thoughts) != f.Holds.Thoughts {
		return nil, nil, false
	}
	maps.Copy(next.block, f.Set)
	for _, name := range f.Unset {
		delete(next.block, name)
	}
	own := map[string]any{"reply": next.reply}
	if len(next.activity) > 0 {
		own["activity"] = next.activity
	}
	if len(next.thoughts) > 0 {
		own["thoughts"] = next.thoughts
	}
	for name, value := range own {
		field, err := json.Marshal(value)
		if err != nil {
			return nil, nil, false
		}
		next.block[name] = field
	}
	whole, err := json.Marshal(map[string]any{"block": next.block, "final": f.Final, "ordinal": next.ordinal, "total": f.Total})
	return next, whole, err == nil
}

// utf16Len is a text's length as the machine counts it.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if n++; r > 0xffff {
			n++
		}
	}
	return n
}
