package api

import "testing"

// A refusal reads as words: the app shows err.Error() as it is ("Could not load the
// roster: …"), so neither JSON nor an HTML page reaches the screen.
func TestHTTPErrorReadsAsWords(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
		want   string
	}{
		{404, `{"error":"Not found"}`, "Not found (404)"},
		{401, `{"error":"Unauthorized — open the pairing URL shown on the desktop."}`, "Unauthorized — open the pairing URL shown on the desktop. (401)"},
		{400, `{"message":"bad seat"}`, "bad seat (400)"},
		{403, `{"error":{"code":"x"}}`, "Not allowed (403)"},
		{502, "<html><body>Bad gateway</body></html>", "The machine could not answer (502)"},
		{409, "workspace exists", "workspace exists (409)"},
		{429, "", "Too many tries; wait a moment (429)"},
		{418, "", "I'm a teapot (418)"},
	} {
		if got := (&HTTPError{Status: c.status, Body: c.body}).Error(); got != c.want {
			t.Errorf("%d %q reads %q, want %q", c.status, c.body, got, c.want)
		}
	}
}
