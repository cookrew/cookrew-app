// Package onetime says whether a web address may be loaded only once.
//
// A desktop browser card has two engines: the web view the person uses and the
// card's Chrome, which agents drive and which follows every address the web
// view reaches (native/app/native_page.go). Most addresses can be loaded twice
// without harm. A sign-in's return cannot: the provider's answer (code and
// state) and Cookrew's own continue step are spent by whichever engine loads
// them first, so the other one is turned away and the person lands back on the
// sign-in page (owner 2026-12-20: Google and GitHub bounced in a second).
// Chrome does not follow to these; it catches up at the next ordinary address.
package onetime

import (
	"net/url"
	"strings"
)

// Address reports whether raw is spent when loaded: an OAuth 2.0 / OpenID
// Connect authorization response (state with code, error or id_token, in the
// query or the fragment), or Cookrew's sign-in continue step.
func Address(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return answer(u.Query()) || answer(fragment(u.Fragment)) || continueStep(u)
}

func fragment(text string) url.Values {
	values, err := url.ParseQuery(text)
	if err != nil {
		return url.Values{}
	}
	return values
}

// answer: an authorization server's reply carries the client's state and one of these.
func answer(v url.Values) bool {
	if v.Get("state") == "" {
		return false
	}
	return v.Get("code") != "" || v.Get("error") != "" || v.Get("id_token") != "" || v.Get("access_token") != ""
}

// continueStep: the auth page's return from a provider, which spends the proof it waits on.
func continueStep(u *url.URL) bool {
	q := u.Query()
	return strings.HasPrefix(u.Host, "auth.") && q.Get("request") != "" && q.Get("continue") != ""
}
