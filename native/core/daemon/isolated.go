//go:build !js

package daemon

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// DaemonPath is the PATH an isolated daemon gets (scripts/daemon-smoke.mjs).
const DaemonPath = "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

// Isolated returns Options for a cookrewd that cannot touch the live app:
// an empty environment with its own HOME, TMPDIR, userData and phone ports,
// herdr kept off its PATH (its session name is fixed, so a second instance
// once closed 56 of the live fleet's panes), no registry and no real browser.
// It mirrors scripts/daemon-smoke.mjs and refuses where herdr is reachable.
//
// base must be short: the CLI socket lives under TMPDIR and a unix socket
// path must fit in 104 bytes on macOS.
func Isolated(base, appRoot string, port int) (Options, error) {
	if o, ok, err := isolatedHere(base, appRoot, port); ok {
		return o, err // Windows: its own walls (isolated_windows.go)
	}
	for _, dir := range strings.Split(DaemonPath, ":") {
		if _, err := os.Stat(filepath.Join(dir, "herdr")); err == nil {
			return Options{}, fmt.Errorf("daemon: herdr is on %s; an isolated daemon could reach the live fleet", DaemonPath)
		}
	}
	if len(base) > 40 {
		return Options{}, fmt.Errorf("daemon: %q is too long a base for the CLI socket", base)
	}
	home := filepath.Join(base, "home")
	tmp := filepath.Join(base, "tmp")
	userData := filepath.Join(base, "userdata")
	for _, d := range []string{home, tmp, userData} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return Options{}, err
		}
	}
	user := os.Getenv("USER")
	if user == "" {
		user = "cookrew"
	}
	return Options{
		Entry:    filepath.Join(appRoot, "out", "daemon", "index.js"),
		UserData: userData,
		Clean:    true,
		Dir:      appRoot,
		Env: append([]string{
			"HOME=" + home,
			"TMPDIR=" + tmp + "/",
			"TMUX_TMPDIR=" + tmp,
			"USER=" + user,
			"LANG=en_US.UTF-8",
			"PATH=" + DaemonPath,
		}, isolatedCookrew(appRoot, port)...),
	}, nil
}

// isolatedCookrew is what every isolated daemon is told, whatever the system: a
// direct multiplexer, no registry, no real browser, its own phone ports.
func isolatedCookrew(appRoot string, port int) []string {
	return []string{
		"COOKREW_MULTIPLEXER=direct",
		"COOKREW_REGISTRY=http://127.0.0.1:9",
		"COOKREW_INTERACTIVE_BROWSER=0",
		"COOKREW_MOBILE_PORT=" + strconv.Itoa(port),
		"COOKREW_MOBILE_HTTPS_PORT=" + strconv.Itoa(port+4),
		"COOKREWD_APP_ROOT=" + appRoot,
		// The owner is this native app: Launch says so (nativeShellEnv), for every daemon.
	}
}
