package source

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
)

// What waits to go up a slow line (renderer path/bridge-outbox.ts). Over the
// relay a POST takes a round trip, and a finger makes sixty positions a
// second, so what is still waiting is folded: the newest position stands for
// the ones before it, and a wheel's deltas add up. After a dropped line, what
// is too old to deliver is blanked: a tap aimed at a picture that has moved on
// must not land, nor the words typed after it. Pure; messages are the socket's
// own text.

const (
	bridgeInputStaleMS = 3000 // BRIDGE_INPUT_STALE_MS
	bridgeBlindMS      = 1500 // BLIND_MS
)

type outboxItem struct {
	text string
	at   int64 // ms, by the caller's clock
}

// readMsg is bridge-outbox.ts · read: a message whose text starts with its t.
func readMsg(text string) map[string]any {
	if !strings.HasPrefix(text, `{"t":`) {
		return nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(text), &m) != nil {
		return nil
	}
	return m
}

func numOr(v any, otherwise float64) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return otherwise
}

func fingers(m map[string]any) int {
	if p, ok := m["points"].([]any); ok {
		return len(p)
	}
	return 1
}

// sameValue is JS === on two decoded JSON values (absent is undefined).
func sameValue(a, b any) bool {
	switch x := a.(type) {
	case nil:
		return b == nil
	case float64, string, bool:
		return a == b
	default:
		_ = x
		return false // objects are never === across two parses
	}
}

// coalesceInput is the two as one message, or ok=false when both must go.
func coalesceInput(waiting, next string) (string, bool) {
	a, b := readMsg(waiting), readMsg(next)
	if a == nil || b == nil || a["t"] != b["t"] {
		return "", false
	}
	switch a["t"] {
	case "move":
		if sameValue(a["buttons"], b["buttons"]) && sameValue(a["mods"], b["mods"]) {
			return next, true
		}
		return "", false
	case "touchmove":
		if fingers(a) == fingers(b) {
			return next, true
		}
		return "", false
	case "compose":
		return next, true
	case "vack":
		if numOr(b["n"], 0) >= numOr(a["n"], 0) {
			return next, true
		}
		return waiting, true
	case "wheel":
		if !sameValue(a["mods"], b["mods"]) {
			return "", false
		}
		return withFields(next, field{"dy", numOr(a["dy"], 0) + numOr(b["dy"], 0)}, field{"dx", numOr(a["dx"], 0) + numOr(b["dx"], 0)}), true
	case "pinch":
		return withFields(next, field{"scale", numOr(a["scale"], 1) * numOr(b["scale"], 1)}), true
	}
	return "", false
}

var aimedKinds = []string{"tap", "down", "move", "wheel", "pinch", "touchstart", "touchmove"}
var typedKinds = []string{"key", "text", "compose", "paste"}

// aimedInput is input aimed at a point of the picture.
func aimedInput(text string) bool {
	m := readMsg(text)
	if m == nil {
		return false
	}
	t, _ := m["t"].(string)
	return slices.Contains(aimedKinds, t)
}

func staleInput(text string, at, now int64) bool {
	return now-at > bridgeInputStaleMS && aimedInput(text)
}

// staleCheck is bridge-outbox.ts · StaleCheck; heardAt/until < 0 are undefined.
type staleCheck struct {
	now      int64
	keysHeld bool
	heardAt  int64
	until    int64
}

func (c staleCheck) blind(at int64) bool {
	return c.heardAt >= 0 && at-c.heardAt > bridgeBlindMS && (c.until < 0 || at <= c.until)
}

// stripStale blanks what is too old to deliver; a batch keeps its length.
func stripStale(batch []outboxItem, c staleCheck) ([]outboxItem, bool) {
	keysHeld := c.keysHeld
	out := make([]outboxItem, len(batch))
	for i, item := range batch {
		out[i] = item
		if aimedInput(item.text) {
			keysHeld = staleInput(item.text, item.at, c.now) || c.blind(item.at)
			if keysHeld {
				out[i].text = ""
			}
			continue
		}
		if m := readMsg(item.text); keysHeld && m != nil {
			if t, _ := m["t"].(string); slices.Contains(typedKinds, t) {
				out[i].text = ""
			}
		}
	}
	return out, keysHeld
}

// encodeMsg is JSON.stringify of a message built with its t first, as every
// renderer message is: the Mac and the outbox read the kind off the front.
func encodeMsg(m map[string]any) string {
	var b bytes.Buffer
	b.WriteByte('{')
	keys := make([]string, 0, len(m))
	for k := range m {
		if k != "t" {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	if _, ok := m["t"]; ok {
		keys = append([]string{"t"}, keys...)
	}
	for i, k := range keys {
		if i > 0 {
			b.WriteByte(',')
		}
		kb, _ := json.Marshal(k)
		vb, _ := json.Marshal(m[k])
		b.Write(kb)
		b.WriteByte(':')
		b.Write(vb)
	}
	b.WriteByte('}')
	return b.String()
}

type field struct {
	key string
	val any
}

// withFields is JSON.stringify({...text, ...fields}): kept keys stay where they were, new ones go last in order.
func withFields(text string, fields ...field) string {
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var order []string
	vals := map[string]json.RawMessage{}
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return text
	}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return text
		}
		k := tok.(string)
		var raw json.RawMessage
		if dec.Decode(&raw) != nil {
			return text
		}
		if _, seen := vals[k]; !seen {
			order = append(order, k)
		}
		vals[k] = raw
	}
	for _, f := range fields {
		if _, ok := vals[f.key]; !ok {
			order = append(order, f.key)
		}
		vals[f.key], _ = json.Marshal(f.val)
	}
	var b bytes.Buffer
	b.WriteByte('{')
	for i, k := range order {
		if i > 0 {
			b.WriteByte(',')
		}
		kb, _ := json.Marshal(k)
		b.Write(kb)
		b.WriteByte(':')
		b.Write(vals[k])
	}
	b.WriteByte('}')
	return b.String()
}
