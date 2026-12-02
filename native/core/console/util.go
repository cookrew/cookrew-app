package console

import (
	"encoding/base64"
	"encoding/json"
	"net/url"
	"strings"
	"unicode/utf8"
)

// SearchParams reads a query as a browser's URLSearchParams does: pairs on
// "&", the name to the first "=", "+" as a space, and a "%" that is no escape
// kept as it is; bytes that are no UTF-8 read as U+FFFD.
func SearchParams(search string) url.Values {
	out := url.Values{}
	search = strings.TrimPrefix(search, "?")
	for _, pair := range strings.Split(search, "&") {
		if pair == "" {
			continue
		}
		name, value, _ := strings.Cut(pair, "=")
		out[formDecode(name)] = append(out[formDecode(name)], formDecode(value))
	}
	return out
}

func unhex(c byte) (byte, bool) {
	switch {
	case '0' <= c && c <= '9':
		return c - '0', true
	case 'a' <= c && c <= 'f':
		return c - 'a' + 10, true
	case 'A' <= c && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

func formDecode(s string) string {
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '+' {
			b = append(b, ' ')
			continue
		}
		if c == '%' && i+2 < len(s) {
			hi, ok1 := unhex(s[i+1])
			lo, ok2 := unhex(s[i+2])
			if ok1 && ok2 {
				b = append(b, hi<<4|lo)
				i += 2
				continue
			}
		}
		b = append(b, c)
	}
	if utf8.Valid(b) {
		return string(b)
	}
	return strings.ToValidUTF8(string(b), "\uFFFD")
}

// b64u is unpadded base64url.
func b64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// record reads a JSON object; nil for anything else.
func record(raw json.RawMessage) map[string]json.RawMessage {
	var m map[string]json.RawMessage
	if len(raw) == 0 || raw[0] != '{' || json.Unmarshal(raw, &m) != nil {
		return nil
	}
	return m
}

// str is a member that is a string.
func str(m map[string]json.RawMessage, k string) (string, bool) {
	raw, ok := m[k]
	if !ok || len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	var s string
	return s, json.Unmarshal(raw, &s) == nil
}

// num is a member that is a number.
func num(m map[string]json.RawMessage, k string) (float64, bool) {
	raw, ok := m[k]
	if !ok || len(raw) == 0 {
		return 0, false
	}
	var f float64
	if c := raw[0]; c != '-' && (c < '0' || c > '9') {
		return 0, false
	}
	return f, json.Unmarshal(raw, &f) == nil
}

// messageOf is the registry's own sentence in an answer, or the fallback.
func messageOf(body json.RawMessage, fallback string) string {
	if m := record(body); m != nil {
		if s, ok := str(m, "message"); ok {
			return s
		}
	}
	return fallback
}
