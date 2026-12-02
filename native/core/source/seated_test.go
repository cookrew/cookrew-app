package source

import "testing"

func TestSeatedJoinsAQuery(t *testing.T) {
	for in, want := range map[string]string{
		"/api/workspace":                  "/api/workspace?seat=s+1",
		"/api/terminal/x/stream?limit=20": "/api/terminal/x/stream?limit=20&seat=s+1",
	} {
		if got := seated(in, "s 1"); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
	if seated("/a?b=1", "") != "/a?b=1" {
		t.Error("no seat changed the path")
	}
}
