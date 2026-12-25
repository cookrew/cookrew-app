package api

import "testing"

// A refusal reads as words: the app shows err.Error() as it is ("Could not load the
// roster: …"), so neither JSON nor an HTML page reaches the screen. Where the machine said
// why, its words alone, on every device: the machine's own window read a refusal so, and a
// phone and the console read the same one with its status after it.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
func TestHTTPErrorReadsAsWords(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
		want   string
	}{
		// The machine's own words, and nothing after them.
		{400, `{"error":"That name is taken."}`, "That name is taken."},
		{404, `{"error":"Workspace 'w9' not found"}`, "Workspace 'w9' not found"},
		{401, `{"error":"Unauthorized — open the pairing URL shown on the desktop."}`, "Unauthorized — open the pairing URL shown on the desktop."},
		{400, `{"message":"bad seat"}`, "bad seat"},
		{409, "workspace exists", "workspace exists"},
		// Nothing a person can read: the status in words, with its number.
		{403, `{"error":{"code":"x"}}`, "Not allowed (403)"},
		{502, "<html><body>Bad gateway</body></html>", "The machine could not answer (502)"},
		{404, "", "Not found (404)"},
		{429, "", "Too many tries; wait a moment (429)"},
		{418, "", "I'm a teapot (418)"},
	} {
		e := &HTTPError{Status: c.status, Body: c.body}
		if got := e.Error(); got != c.want {
			t.Errorf("%d %q reads %q, want %q", c.status, c.body, got, c.want)
		}
	}
}

// Message is the words without the number, for a line that says the status its own way.
func TestHTTPErrorMessageHasNoStatus(t *testing.T) {
	if got := (&HTTPError{Status: 502, Body: "<html></html>"}).Message(); got != "The machine could not answer" {
		t.Errorf("a 502's words: %q", got)
	}
	if got := (&HTTPError{Status: 400, Body: `{"error":"That name is taken."}`}).Message(); got != "That name is taken." {
		t.Errorf("the machine's words: %q", got)
	}
}
