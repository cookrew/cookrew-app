package rtcplane

import (
	"encoding/json"
	"strings"
	"unicode/utf16"
)

// Reading JSON as the Mac's TypeScript reads it: by the type each member
// really has (`typeof x === 'string'`), and lengths in JavaScript's units.

// jsLen is a string's length as JavaScript counts it: UTF-16 code units.
func jsLen(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// jsCut is `s.slice(0, max)`, never splitting a character.
func jsCut(s string, max int) string {
	n := 0
	for i, r := range s {
		if n += utf16.RuneLen(r); n > max {
			return s[:i]
		}
	}
	return s
}

func jsonString(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", false
	}
	return s, true
}

func jsonNumber(raw json.RawMessage) (float64, bool) {
	if len(raw) == 0 || !(raw[0] == '-' || (raw[0] >= '0' && raw[0] <= '9')) {
		return 0, false
	}
	var n float64
	if err := json.Unmarshal(raw, &n); err != nil {
		return 0, false
	}
	return n, true
}

func jsonTrue(raw json.RawMessage) bool { return string(raw) == "true" }

// jsonHeaders is validHeaders and lowercaseKeys: an object of at most 64 string
// values, its names lower-cased. An array, a null or any other value is refused.
func jsonHeaders(raw json.RawMessage) (map[string]string, bool) {
	if len(raw) == 0 || raw[0] != '{' {
		return nil, false
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil || len(obj) > MaxHeaders {
		return nil, false
	}
	out := make(map[string]string, len(obj))
	for name, value := range obj {
		s, ok := jsonString(value)
		if !ok {
			return nil, false
		}
		out[strings.ToLower(name)] = s
	}
	return out, true
}
