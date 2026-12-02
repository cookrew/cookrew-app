//go:build !js

package main

import "os"

// p2SandboxBrowserEnv lets a -sandbox run opt into the headless Chrome engine
// the app in use has (COOKREW_SANDBOX_BROWSER=1). A sandbox turns it off by
// default (core/daemon · Isolated: COOKREW_INTERACTIVE_BROWSER=0), and then a
// browser card has no engine at all on this app — the renderer's <webview>
// fallback has no MyGo counterpart — so the page path the owner uses could not
// be looked at in a sandbox. Appended last, it wins (os/exec keeps the last).
func p2SandboxBrowserEnv(env []string) []string {
	if os.Getenv("COOKREW_SANDBOX_BROWSER") == "1" {
		return append(env, "COOKREW_INTERACTIVE_BROWSER=1")
	}
	return env
}
