package main

import (
	"net/url"
	"regexp"
	"strings"
)

// A PROVIDER'S SIGN-IN RUNS IN THE PHONE'S BROWSER (owner 12-08: Google refused it in the
// app: 「google无法登录，修复」). Google turns away a web view, so when the console's web view
// (on auth.cookrew.dev) goes to a provider's sign-in, the app opens that address in the
// phone's browser instead. The registry knows the trip is the app's by the user agent
// (phoneMark), and the provider's answer, there, ends on a page whose link opens
// cookrew-phone://oauth: NOTHING is in it. The proof waits on the sign-in request, which
// only the web view that claimed it can continue; the app reloads that request's page,
// and the page finishes the sign-in as it does after any provider.

// phoneMark is what the console's web view adds to its user agent (src/shared/oauth.ts · PHONE_APP_MARK).
const phoneMark = "CookrewPhone/1"

// authOrigin is where the console's sign-in pages are.
const authOrigin = "https://auth.cookrew.dev"

// returnScheme is the app's own scheme (mygo.json urlSchemes; PHONE_APP_SCHEME).
const returnScheme = "cookrew-phone"

var requestID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

// providerSignIn says whether a navigation is a provider's sign-in page, which the phone's browser opens.
func providerSignIn(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil {
		return false
	}
	switch strings.ToLower(u.Host) {
	case "accounts.google.com":
		return strings.HasPrefix(u.Path, "/o/oauth2/")
	case "github.com":
		return u.Path == "/login/oauth/authorize"
	}
	return false
}

// isReturn says whether an opened link is the app's way back from a provider: cookrew-phone://oauth.
func isReturn(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == returnScheme && u.Host == "oauth"
}

// requestPage is the sign-in page to load again after a provider trip: the request the web
// view is on, from the fixed auth origin. Anything else (another page, a bad id) is no page.
func requestPage(current string) (string, bool) {
	u, err := url.Parse(current)
	if err != nil || u.Scheme+"://"+u.Host != authOrigin {
		return "", false
	}
	id := u.Query().Get("request")
	if !requestID.MatchString(id) {
		return "", false
	}
	return authOrigin + "/?request=" + id, true
}
