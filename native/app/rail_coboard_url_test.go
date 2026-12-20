package app

import "testing"

// A coboard's page is /d/<room> on this Mac's Note host or on note.cookrew.dev, however the
// address is written; anything else is not, parsed or not.
func TestIsCoboardURL(t *testing.T) {
	for raw, want := range map[string]bool{
		"http://127.0.0.1:55781/d/cookrew-dev":   true,
		"http://localhost:5410/d/team":           true,
		"https://note.cookrew.dev/d/room/":       true,
		"http://%6cocalhost:5410/d/team":         false,
		"http://localhost:5410/%64/team":         true,
		"http://127.0.0.1:55781/d/":              false,
		"http://127.0.0.1:55781/d/a/agents.txt":  false,
		"http://127.0.0.1:55781/":                false,
		"https://example.com/d/room":             false,
		"https://example.com/?next=localhost/d/": false,
		"https://github.com/cookrew/cookrew-app": false,
		"file:///store/report.html":              false,
		"localhost/d/team":                       false,
		"":                                       false,
		"http://[::1":                            false,
	} {
		if got := isCoboardURL(raw); got != want {
			t.Errorf("isCoboardURL(%q) = %v, want %v", raw, got, want)
		}
	}
}
