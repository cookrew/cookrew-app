//go:build !js

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/daemon"
)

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
// On Windows the claim is HKEY_CURRENT_USER\Software\Classes\<scheme>, whose
// open command is this executable with the link (mygo · RegisterURLScheme).
func claimsURLSchemes(bundle, sandbox string, side bool) bool {
	return bundle != "" && sandbox == "" && !side
}

// installedApp is where this run's app is installed, "" for a checkout's run:
// the .app on a Mac (update.Running), and on Windows the folder of Cookrew.exe
// when it sits in the layout core/daemon · BundleOf knows (W1), the same test
// that has it run the bundle's own daemon. An installed app hears its links
// through MyGo (OnOpenURL), the one it was started with included.
func installedApp() string {
	if runtime.GOOS != "windows" {
		return runBundle()
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if _, ok := daemon.BundleOf(exe); !ok {
		return ""
	}
	return filepath.Dir(exe)
}

// isAppLink says whether arg is a link of one of urlSchemes.
func isAppLink(arg string) bool {
	scheme, _, ok := strings.Cut(arg, ":")
	if !ok {
		return false
	}
	for _, s := range urlSchemes {
		if strings.EqualFold(scheme, s) {
			return true
		}
	}
	return false
}

// launchLink is the cookrew:// link among a launch's arguments, if any: what a
// checkout's run hands main itself (deep-link.ts · deepLinkInArgv's shape).
func launchLink(args []string) string {
	for _, arg := range args {
		if strings.HasPrefix(arg, "cookrew://") {
			return arg
		}
	}
	return ""
}

// secondInstanceArgs is what main hears of a second launch. Windows starts the
// app again with a link as its argument; MyGo hands that link to OnOpenURL and
// the launch to OnSecondInstance, both. Where OnOpenURL listens (an installed
// app), the link is its alone, or main would act on it twice: once as a link,
// once out of the second launch's argv (index.ts · 'second-instance').
func secondInstanceArgs(args []string, linksByOpenURL bool) []string {
	if !linksByOpenURL {
		return args
	}
	out := make([]string, 0, len(args))
	for _, arg := range args {
		if !isAppLink(arg) {
			out = append(out, arg)
		}
	}
	return out
}
