//go:build !js

package main

// urlSchemes are the links this app takes from the OS: cookrew:// is the
// account's (the daemon knows its shapes), cookrew-machine://<id> opens that
// machine here (app/machine_url.go, B5). mygo.json · urlSchemes declares the
// same list, and the bundle's Info.plist carries it (scripts/mygo-graft.cjs):
// macOS refuses to hand the app a scheme its bundle does not declare.
var urlSchemes = []string{"cookrew", "cookrew-machine"}

// claimsURLSchemes says whether this run makes itself the OS's handler for
// them. Only the app in use does: a -sandbox run is a trial beside it, and the
// side copy declares none (its Info.plist has no CFBundleURLTypes). Either one
// claiming would take the app in use's links, or fail at every start trying.
func claimsURLSchemes(bundle, sandbox string, side bool) bool {
	return bundle != "" && sandbox == "" && !side
}
