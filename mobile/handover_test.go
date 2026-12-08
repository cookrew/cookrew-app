package main

import "testing"

func TestHandOverLink(t *testing.T) {
	tok := "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde"
	if !handOverLink("https://auth.cookrew.dev/continue?t=" + tok) {
		t.Fatal("the hand-over link was not seen")
	}
	for _, u := range []string{
		"intent://auth.cookrew.dev/continue?t=" + tok + "#Intent;scheme=https;package=com.android.chrome;end",
		"http://auth.cookrew.dev/continue?t=" + tok,
		"https://auth.cookrew.dev.evil.example/continue?t=" + tok,
		"https://evil.example/continue?t=" + tok,
		"https://user@auth.cookrew.dev/continue?t=" + tok,
		"https://auth.cookrew.dev/continue",
		"https://auth.cookrew.dev/continue?t=short",
		"https://auth.cookrew.dev/continue?t=" + tok + "&next=https://evil.example",
		"https://auth.cookrew.dev/continue?t=" + tok + "#x",
		"https://auth.cookrew.dev/?request=" + tok,
		"https://auth.cookrew.dev/continue/x?t=" + tok,
	} {
		if handOverLink(u) {
			t.Errorf("%s: must stay in the web view", u)
		}
	}
}
