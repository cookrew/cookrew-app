package main

import "testing"

func TestProviderSignIn(t *testing.T) {
	yes := []string{
		"https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y",
		"https://github.com/login/oauth/authorize?client_id=x",
	}
	no := []string{
		"https://auth.cookrew.dev/?request=abc",
		"https://github.com/login",
		"https://github.com/cookrew",
		"http://accounts.google.com/o/oauth2/v2/auth",
		"https://accounts.google.com.evil.example/o/oauth2/v2/auth",
		"https://user@accounts.google.com/o/oauth2/v2/auth",
		"cookrew-phone://oauth",
	}
	for _, u := range yes {
		if !providerSignIn(u) {
			t.Errorf("%s: want the phone's browser", u)
		}
	}
	for _, u := range no {
		if providerSignIn(u) {
			t.Errorf("%s: want the web view", u)
		}
	}
}

func TestIsReturn(t *testing.T) {
	if !isReturn("cookrew-phone://oauth") || !isReturn("cookrew-phone://oauth?x=1") {
		t.Fatal("the app's return link not seen")
	}
	for _, u := range []string{"cookrew://oauth", "cookrew-phone://other", "https://oauth"} {
		if isReturn(u) {
			t.Errorf("%s: not the return link", u)
		}
	}
}

func TestRequestPage(t *testing.T) {
	id := "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde"
	got, ok := requestPage("https://auth.cookrew.dev/?request=" + id + "&continue=1")
	if !ok || got != "https://auth.cookrew.dev/?request="+id {
		t.Fatalf("got %q %v", got, ok)
	}
	for _, cur := range []string{
		"https://console.cookrew.dev/?request=" + id,
		"https://auth.cookrew.dev.evil.example/?request=" + id,
		"http://auth.cookrew.dev/?request=" + id,
		"https://auth.cookrew.dev/?request=short",
		"https://auth.cookrew.dev/?request=" + id + "%26next%3Dhttps://evil",
		"https://auth.cookrew.dev/",
	} {
		if p, ok := requestPage(cur); ok {
			t.Errorf("%s: want no page, got %q", cur, p)
		}
	}
}
