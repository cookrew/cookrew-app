// Package ownerlink is the owner's end of the line to cookrewd: one JSON
// object per line over a socket the daemon reads as file descriptor 3.
//
// It mirrors src/main/daemon/owner-link.ts and owner-client.ts. Frames:
//
//	owner → daemon  {"t":"invoke","id":N,"channel":C,"args":[…]}
//	                {"t":"send","channel":C,"args":[…]}
//	                {"t":"window","target":"window"|"contents","name":N,"args":[…]}
//	daemon → owner  {"t":"result","id":N,"ok":true,"value":V}
//	                {"t":"result","id":N,"ok":false,"error":E}
//	                {"t":"event","channel":C,"args":[…]}
//
// Bytes cross as {"$bytes": base64}. An object that already has a key
// starting with "$" is wrapped as {"$obj": {…}}, so content never passes for
// bytes.
package ownerlink

import (
	"encoding/base64"
	"encoding/json"
	"strings"
)

const (
	bytesKey   = "$bytes"
	escapedKey = "$obj"
	// MaxLine is the longest line either side accepts (owner-link.ts MAX_LINE).
	MaxLine = 64 * 1024 * 1024
)

// Encode turns a Go value into the generic form that crosses the link:
// []byte becomes {"$bytes": …} and maps with a "$" key are wrapped. Values
// of other types (structs, typed slices) go through encoding/json first.
func Encode(v any) any {
	switch x := v.(type) {
	case nil, bool, string, float64, float32, int, int8, int16, int32, int64,
		uint, uint8, uint16, uint32, uint64, json.Number:
		return x
	case []byte:
		return map[string]any{bytesKey: base64.StdEncoding.EncodeToString(x)}
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = Encode(e)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(x))
		escape := false
		for k, e := range x {
			out[k] = Encode(e)
			if strings.HasPrefix(k, "$") {
				escape = true
			}
		}
		if escape {
			return map[string]any{escapedKey: out}
		}
		return out
	default:
		raw, err := json.Marshal(x)
		if err != nil {
			return nil
		}
		var generic any
		if json.Unmarshal(raw, &generic) != nil {
			return nil
		}
		return Encode(generic)
	}
}

// Decode is the inverse of Encode on a value json.Unmarshal produced.
func Decode(v any) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = Decode(e)
		}
		return out
	case map[string]any:
		if len(x) == 1 {
			if s, ok := x[bytesKey].(string); ok {
				if b, err := base64.StdEncoding.DecodeString(s); err == nil {
					return b
				}
			}
			if inner, ok := x[escapedKey].(map[string]any); ok {
				out := make(map[string]any, len(inner))
				for k, e := range inner {
					out[k] = Decode(e)
				}
				return out
			}
		}
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = Decode(e)
		}
		return out
	default:
		return x
	}
}

// encodeLine is one frame as a line of JSON, newline included.
func encodeLine(frame map[string]any) ([]byte, error) {
	b, err := json.Marshal(Encode(frame))
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

// decodeLine parses one line into a decoded generic value.
func decodeLine(line []byte) (any, error) {
	var v any
	if err := json.Unmarshal(line, &v); err != nil {
		return nil, err
	}
	return Decode(v), nil
}
