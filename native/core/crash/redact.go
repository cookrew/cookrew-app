//go:build !js

// Package crash is the MyGo app's crash reports: captured and packaged as
// Sentry events (sentry-go), redacted and written to
// <COOKREW_HOME>/crash-reports/<event id>.json — the same folder and format
// the daemon writes (src/main/crash-report.ts, src/shared/crash-report.ts) —
// and sent as a Sentry envelope ONLY when the person says so (app/crash_sheet.go),
// to the DSN the build names. Nothing here uploads on its own: the SDK's
// transport goes nowhere and BeforeSend always answers nil.
package crash

import (
	"encoding/json"
	"regexp"
	"strings"
)

// The rules, in the order src/shared/crash-redact.ts runs them; both are held
// to tests/fixtures/crash-redact-cases.json.
var rules = []struct {
	re   *regexp.Regexp
	with string
}{
	{regexp.MustCompile(`(?i)\b((?:https?|wss?)://[^\s?#"'<>]+)\?[^\s#"'<>]*`), "${1}?[query]"},
	{regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), "[email]"},
	{regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}`), "${1} [token]"},
	{regexp.MustCompile(`(?i)\b(password|passwd|passcode|secret|token|api[_-]?key|access[_-]?key|authorization|cookie)(["']?\s*[:=]\s*["']?)[^\s"',;&]+`), "${1}${2}[redacted]"},
	{regexp.MustCompile(`\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}`), "[token]"},
	{regexp.MustCompile(`\bot_[A-Za-z0-9_-]{12,}`), "[token]"},
	{regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{20,}`), "[token]"},
	{regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{20,}`), "[token]"},
	{regexp.MustCompile(`\bxox[abprs]-[A-Za-z0-9-]{10,}`), "[token]"},
	{regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`), "[token]"},
	{regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`), "[token]"},
}

var otherHomes = []struct {
	re   *regexp.Regexp
	with string
}{
	{regexp.MustCompile(`/Users/[^/\s"'<>:]+`), "/Users/[user]"},
	{regexp.MustCompile(`/home/[^/\s"'<>:]+`), "/home/[user]"},
	{regexp.MustCompile(`([A-Za-z]:\\\\?Users\\\\?)[^\\\s"'<>:]+`), "${1}[user]"},
}

// Redact is one string with this machine's home folder home (may be empty).
func Redact(text, home string) string {
	out := text
	for _, r := range rules {
		out = r.re.ReplaceAllString(out, r.with)
	}
	if len(home) > 1 {
		out = strings.ReplaceAll(out, home, "~")
	}
	for _, r := range otherHomes {
		out = r.re.ReplaceAllString(out, r.with)
	}
	return out
}

// RedactValue redacts every string in a decoded JSON value, keys included.
func RedactValue(v any, home string) any {
	switch t := v.(type) {
	case string:
		return Redact(t, home)
	case []any:
		out := make([]any, len(t))
		for i, item := range t {
			out[i] = RedactValue(item, home)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, item := range t {
			out[Redact(k, home)] = RedactValue(item, home)
		}
		return out
	default:
		return v
	}
}

// RedactJSON is RedactValue over JSON text.
func RedactJSON(raw []byte, home string) (json.RawMessage, error) {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, err
	}
	return json.Marshal(RedactValue(v, home))
}
