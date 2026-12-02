//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"strings"
)

// THE SHIPPED APP (P8). Cookrew.app is still built by electron-builder, but its
// executable is this MyGo app; the Electron binary stays beside it, renamed
// cookrewd, as the daemon's Node (ELECTRON_RUN_AS_NODE: node-pty keeps
// Electron's ABI), and the daemon's JavaScript is in the bundle's app.asar
// (scripts/mygo-graft.cjs lays it out):
//
//	Cookrew.app/Contents/MacOS/Cookrew        this app
//	Cookrew.app/Contents/MacOS/cookrewd       Electron, run as Node
//	Cookrew.app/Contents/Resources/app.asar   out/daemon/index.js and node_modules
//
// The daemon knows the bundle by where its entry lies (isolation.ts ·
// bundledResources) and is then packaged; with COOKREWD_RELEASE it is the live app.

// RuntimeName is the Electron binary's name inside the bundle.
const RuntimeName = "cookrewd"

// Bundle is where a shipped app keeps its daemon.
type Bundle struct {
	// Resources is Contents/Resources; Runtime is Contents/MacOS/cookrewd;
	// Entry is the daemon's entry inside app.asar.
	Resources, Runtime, Entry string
}

// BundleOf finds the bundle an executable at exe runs from: a .app whose
// Contents/MacOS holds cookrewd beside it and whose Resources hold app.asar.
func BundleOf(exe string) (Bundle, bool) {
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	macos := filepath.Dir(exe)
	contents := filepath.Dir(macos)
	if filepath.Base(macos) != "MacOS" || filepath.Base(contents) != "Contents" || !strings.HasSuffix(filepath.Dir(contents), ".app") {
		return Bundle{}, false
	}
	b := Bundle{
		Resources: filepath.Join(contents, "Resources"),
		Runtime:   filepath.Join(macos, RuntimeName),
	}
	b.Entry = filepath.Join(b.Resources, "app.asar", "out", "daemon", "index.js")
	for _, f := range []string{b.Runtime, filepath.Join(b.Resources, "app.asar")} {
		if _, err := os.Stat(f); err != nil {
			return Bundle{}, false
		}
	}
	return b, true
}

// appRoot is the daemon's app root: the asar (its package.json is there).
func (b Bundle) appRoot() string { return filepath.Join(b.Resources, "app.asar") }

// Isolated is Isolated for the bundle's own daemon: the same walls, its runtime
// and entry, run from Resources (a folder inside an asar is no working directory),
// and no telemetry (a sandbox is no user).
func (b Bundle) Isolated(base string, port int) (Options, error) {
	o, err := Isolated(base, b.appRoot(), port)
	if err != nil {
		return o, err
	}
	o.Runtime, o.Entry, o.Dir = b.Runtime, b.Entry, b.Resources
	o.Env = append(o.Env, "COOKREW_TELEMETRY=0")
	return o, nil
}

// LiveAt is Live with another userData: a test copy of the app ("Cookrew MyGo",
// identifier …app.side) keeps its own account, workspaces and keys while the
// app in use keeps its own — both running at once, side by side.
func (b Bundle) LiveAt(userData string) (Options, error) {
	o, err := b.Live()
	if err != nil {
		return o, err
	}
	o.UserData = userData
	return o, nil
}

// Live is the bundle's daemon as the app in use: the user's own environment,
// the userData the Electron app kept (~/Library/Application Support/cookrew,
// so workspaces, keys and grants carry over), and COOKREWD_RELEASE, which the
// daemon accepts only from inside a bundle.
func (b Bundle) Live() (Options, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Options{}, err
	}
	return Options{
		Runtime:  b.Runtime,
		Entry:    b.Entry,
		UserData: filepath.Join(home, "Library", "Application Support", "cookrew"),
		Dir:      b.Resources,
		Env:      []string{"COOKREWD_RELEASE=1", "COOKREWD_APP_ROOT=" + b.appRoot()},
	}, nil
}
