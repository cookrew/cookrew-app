package onetime

import "testing"

func TestAddress(t *testing.T) {
	spent := []string{
		// The providers' returns, as recorded on auth.cookrew.dev (owner 2026-12-20).
		"https://auth.cookrew.dev/v2/oauth/google/callback?state=C7v3&iss=https%3A%2F%2Faccounts.google.com&code=4%2F0Ab&scope=email&authuser=0&prompt=none",
		"https://auth.cookrew.dev/v2/oauth/github/callback?code=abc&state=xyz",
		"https://auth.cookrew.dev/v2/oauth/github/callback?state=xyz&error=access_denied",
		// Implicit and hybrid flows answer in the fragment.
		"https://app.example/cb#state=s1&id_token=eyJ",
		"https://app.example/cb#access_token=t&state=s1&token_type=bearer",
		// Cookrew's own continue step after the provider.
		"https://auth.cookrew.dev/?request=zqf4nZ&continue=1",
		"https://auth.cookrew.localhost/?request=r1&continue=1",
		// A provider's answer passed on as a signed token (Cloudflare, owner 2026-12-23), under any name.
		"https://dash.example.com/login/google?oidcJwt=eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
		"https://app.example/welcome?t=eyJhbGciOiJIUzI1NiJ9.eyJuIjoxfQ.c2ln",
		"https://app.example/start#jwt=eyJhbGciOiJIUzI1NiJ9.eyJuIjoxfQ.c2ln",
		// Other sign-ins' returns: CAS, SAML's artifact, an e-mailed link, a code with no state.
		"https://app.example/cas/validate?ticket=ST-1856339",
		"https://app.example/saml/acs?SAMLart=AAQAAMh48",
		"https://app.example/auth/magic-link?token=9f8e7d",
		"https://app.example/users/sign_in?login_token=9f8e7d",
		"https://app.example/oauth/callback?code=4f0a",
	}
	for _, raw := range spent {
		if !Address(raw) {
			t.Errorf("Address(%q) = false, want true", raw)
		}
	}
	ordinary := []string{
		"https://auth.cookrew.dev/?request=zqf4nZ",
		"https://auth.cookrew.dev/?request=zqf4nZ&denied=1",
		"https://auth.cookrew.dev/account",
		"https://auth.cookrew.dev/ops",
		"https://github.com/login/oauth/authorize?client_id=Ov23&state=xyz&redirect_uri=https%3A%2F%2Fauth.cookrew.dev",
		"https://accounts.google.com/v3/signin/accountchooser?client_id=1029&continue=https://accounts.google.com/x",
		"https://example.com/search?code=1234",
		"https://example.com/?continue=1&request=2",
		"https://docs.example/page#state",
		// Sign-in pages that hand nothing over, and a kicked-out visit's.
		"https://dash.example.com/login?redirect_uri=%2F%3Fto%3D%2F%3Aaccount%2Fdomains%2Fregister",
		"https://dash.example.com/login?oidc_error=login.oidc.error.generic",
		"https://dash.example.com/?to=/:account/domains/register",
		"https://app.example/login?csrf_token=abc",
		"https://app.example/login?token=",
		// The same words where nothing is about signing in.
		"https://jobs.example/issues?ticket=1234",
		"https://shop.example/items?token=blue",
		"https://blog.example/author/jane?code=1",
		"file:///Users/me/report.html",
		"about:blank",
		"::not a url",
	}
	for _, raw := range ordinary {
		if Address(raw) {
			t.Errorf("Address(%q) = true, want false", raw)
		}
	}
}
