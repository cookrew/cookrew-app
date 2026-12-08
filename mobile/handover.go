package main

import (
	"net/url"
	"regexp"
)

// THE PASSKEY STEP, HANDED TO THE PHONE'S BROWSER (owner 12-08: 「OPEN CHROME是打不开的」).
// The app's web view cannot use a passkey, so the auth page offers to finish that step in a
// browser that can. In a browser it opens Chrome with an intent: link, which a web view never
// loads (MyGo hands it to Android raw, which finds nothing). In the app the page navigates to
// the hand-over link itself (registry/assets/auth-enrol.js · opener), and the app opens exactly
// that link, and nothing else, in the phone's browser. The page then waits and finishes the
// sign-in by itself, so nothing comes back to the app.

// handOverToken is the one-use token of a hand-over link (registry · v2-factor-routes elsewhere).
var handOverToken = regexp.MustCompile(`^[A-Za-z0-9_-]{16,256}$`)

// handOverLink says whether a navigation is the auth origin's passkey hand-over,
// https://auth.cookrew.dev/continue?t=<token>, and nothing more.
func handOverLink(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" {
		return false
	}
	if u.Scheme+"://"+u.Host != authOrigin || u.Path != "/continue" {
		return false
	}
	q := u.Query()
	return len(q) == 1 && len(q["t"]) == 1 && handOverToken.MatchString(q.Get("t"))
}
