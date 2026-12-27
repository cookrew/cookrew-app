package source

import (
	"encoding/json"
	"maps"
)

// An activity as what changed since the last one of that agent on the stream (activity-parts.ts):
// the machine sends each agent whole once a connection, then the fields that differ. Put together
// here, whoever hears an activity is given a whole one, as from a machine that sends nothing else.

// heldActivity is an agent's activity as this stream last made it, its fields unread, and how many
// parts were laid over its whole one.
type heldActivity struct {
	fields map[string]json.RawMessage
	n      int
}

// activityParts is what one connection holds, by terminal. One goroutine's: the stream's.
type activityParts map[string]heldActivity

// whole notes a whole activity: the next part of that agent is laid over it.
func (p activityParts) whole(raw json.RawMessage) {
	var fields map[string]json.RawMessage
	if id := terminalOf(raw); id != "" && json.Unmarshal(raw, &fields) == nil {
		p[id] = heldActivity{fields: fields}
	}
}

// laid is the whole activity a part makes. False: the part is not the next one of what is held.
func (p activityParts) laid(raw json.RawMessage) (json.RawMessage, bool) {
	var part struct {
		N    int                        `json:"n"`
		Set  map[string]json.RawMessage `json:"set"`
		Gone []string                   `json:"gone"`
	}
	id := terminalOf(raw)
	held, ok := p[id]
	if !ok || json.Unmarshal(raw, &part) != nil || part.N != held.n+1 {
		return nil, false
	}
	fields := maps.Clone(held.fields)
	maps.Copy(fields, part.Set)
	for _, name := range part.Gone {
		delete(fields, name)
	}
	whole, err := json.Marshal(fields)
	if err != nil {
		return nil, false
	}
	p[id] = heldActivity{fields: fields, n: part.N}
	return whole, true
}

func terminalOf(raw json.RawMessage) string {
	var said struct {
		TerminalID string `json:"terminalId"`
	}
	if json.Unmarshal(raw, &said) != nil {
		return ""
	}
	return said.TerminalID
}
