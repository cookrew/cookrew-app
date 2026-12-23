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
//
// They are known by what a sign-in's return looks like, not by one provider's
// parameter names (Cloudflare's is ?oidcJwt=, 2026-12-23): a signed token in
// the address, or a credential handed to an address that is about signing in.
package onetime

import (
	"net/url"
	"regexp"
	"strings"
)

// Address reports whether raw is spent when loaded: an OAuth 2.0 / OpenID
// Connect authorization response (state with code, error or id_token, in the
// query or the fragment), a signed token or a sign-in credential in either, or
// Cookrew's sign-in continue step.
func Address(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	query, frag := u.Query(), fragment(u.Fragment)
	return answer(query) || answer(frag) || handsOver(u.Path, query) || handsOver(u.Path, frag) || continueStep(u)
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

// signedToken is a JWT, whatever the parameter that carries it is called: its
// header is a JSON object, so it starts with the base64url of {".
var signedToken = regexp.MustCompile(`^eyJ[\w-]+\.[\w-]+\.[\w-]*$`)

// signInPath is a path about signing in: one of its words says so.
var signInPath = regexp.MustCompile(`(?i)(^|[/._-])(log[-_]?in|sign[-_]?in|sign[-_]?on|auth|authn|authenticate|oauth2?|oidc|sso|saml2?|cas|acs|callback|verify|magic(-?link)?|session)([/._-]|$)`)

// credentials are the names a one-time credential goes by, lower case and
// without separators; the last word is enough (loginToken, one_time_code).
var credentials = regexp.MustCompile(`(token|jwt|assertion|ticket|otp|onetimecode|authcode|samlresponse|samlart)$`)

// notCredentials end the same way and are good for more than one load.
var notCredentials = regexp.MustCompile(`(csrf|xsrf|requestverification)token$`)

// handsOver: the address hands a credential to the page it opens.
func handsOver(path string, v url.Values) bool {
	about := signInPath.MatchString(path)
	for name, values := range v {
		if len(values) == 0 || values[0] == "" {
			continue
		}
		if signedToken.MatchString(values[0]) {
			return true
		}
		if !about {
			continue
		}
		plain := strings.NewReplacer("_", "", "-", "", ".", "").Replace(strings.ToLower(name))
		if plain == "code" || credentials.MatchString(plain) && !notCredentials.MatchString(plain) {
			return true
		}
	}
	return false
}
