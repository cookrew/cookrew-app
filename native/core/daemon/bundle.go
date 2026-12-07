//go:build !js

package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// THE SHIPPED APP (P8). Cookrew.app is still built by electron-builder, but its
// executable is this MyGo app, and cookrewd beside it is the daemon's Node
// (scripts/mygo-graft.cjs lays it out):
//
//	Cookrew.app/Contents/MacOS/Cookrew        this app
//	Cookrew.app/Contents/MacOS/cookrewd       a plain node (node-runtime.cjs)
//	Cookrew.app/Contents/Resources/app/       out/daemon/index.js and node_modules
//
// or, as 0.7.0–0.7.x shipped and COOKREW_DAEMON_RUNTIME=electron still packs it,
// cookrewd is the Electron binary run as Node and the JavaScript is in
// Resources/app.asar. The folder wins when both are there.
//
// The daemon knows the bundle by where its entry lies (isolation.ts ·
// bundledResources) and is then packaged; with COOKREWD_RELEASE it is the live app.
//
// On Linux the shipped app is a folder (scripts/mygo-graft-linux.cjs), electron-builder's
// linux-unpacked with Electron taken out:
//
//	cookrew/cookrew              this app
//	cookrew/cookrewd             a plain node (node-runtime.cjs, linux)
//	cookrew/resources/app/       out/daemon/index.js and node_modules

// RuntimeName is the daemon's runtime's name inside the bundle.
const RuntimeName = "cookrewd"

// On Windows (WINDOWS.md) the app is a folder, and electron-builder's
// resources folder holds the daemon's JavaScript:
//
//	Cookrew.exe                this app
//	cookrewd.exe               Node 24.19.0 win-x64
//	resources\app\             out\daemon\index.js and node_modules (or resources\app.asar)
const windowsRuntimeName = "cookrewd.exe"

// Bundle is where a shipped app keeps its daemon.
type Bundle struct {
	// Resources is Contents/Resources; Runtime is Contents/MacOS/cookrewd;
	// Entry is the daemon's entry inside Root, the app (Resources/app or app.asar).
	Resources, Runtime, Entry, Root string
}

// BundleOf finds the bundle an executable at exe runs from: a .app whose
// Contents/MacOS holds cookrewd beside it and whose Resources hold the app
// (a folder with out/daemon/index.js, or app.asar); on Linux, a folder that
// holds cookrewd and resources/app beside it (linuxBundleOf).
func BundleOf(exe string) (Bundle, bool) {
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	switch runtime.GOOS {
	case "linux":
		return linuxBundleOf(exe)
	case "windows":
		return windowsBundle(filepath.Dir(exe))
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
	if _, err := os.Stat(b.Runtime); err != nil {
		return Bundle{}, false
	}
	return b.withRoot()
}

// windowsBundle is BundleOf for the folder a Windows app runs from.
func windowsBundle(dir string) (Bundle, bool) {
	b := Bundle{
		Resources: filepath.Join(dir, "resources"),
		Runtime:   filepath.Join(dir, windowsRuntimeName),
	}
	if _, err := os.Stat(b.Runtime); err != nil {
		return Bundle{}, false
	}
	return b.withRoot()
}

// withRoot finds the app in Resources: a folder with out/daemon/index.js, or app.asar.
func (b Bundle) withRoot() (Bundle, bool) {
	for _, root := range []string{"app", "app.asar"} {
		entry := filepath.Join(b.Resources, root, "out", "daemon", "index.js")
		if root == "app.asar" {
			// Not a folder to a Go stat: the asar's presence is what says so.
			if _, err := os.Stat(filepath.Join(b.Resources, root)); err != nil {
				continue
			}
		} else if _, err := os.Stat(entry); err != nil {
			continue
		}
		b.Root, b.Entry = filepath.Join(b.Resources, root), entry
		return b, true
	}
	return Bundle{}, false
}

// linuxBundleOf is BundleOf for the Linux folder: cookrewd beside the executable, and
// resources/app/out/daemon/index.js under it. Only a folder, never an asar: a plain node
// reads none. No checkout has both (its resources/ is the repository's, with no app/).
func linuxBundleOf(exe string) (Bundle, bool) {
	dir := filepath.Dir(exe)
	b := Bundle{
		Resources: filepath.Join(dir, "resources"),
		Runtime:   filepath.Join(dir, RuntimeName),
	}
	if fi, err := os.Stat(b.Runtime); err != nil || fi.IsDir() {
		return Bundle{}, false
	}
	b.Root = filepath.Join(b.Resources, "app")
	b.Entry = filepath.Join(b.Root, "out", "daemon", "index.js")
	if _, err := os.Stat(b.Entry); err != nil {
		return Bundle{}, false
	}
	return b, true
}

// LiveUserData is the folder the Electron app kept as its userData, which the
// shipped MyGo app's daemon keeps on with: ~/Library/Application Support/cookrew on
// the Mac, %APPDATA%\Cookrew on Windows (electron-builder's productName; Windows
// does not tell the two spellings apart), $XDG_CONFIG_HOME/cookrew (~/.config/cookrew)
// on Linux — Electron's appData and package.json's name.
func LiveUserData() (string, error) {
	if runtime.GOOS == "windows" {
		appData, err := os.UserConfigDir()
		return filepath.Join(appData, "Cookrew"), err
	}
	if runtime.GOOS == "darwin" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Application Support", "cookrew"), nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "cookrew"), nil
}

// appRoot is the daemon's app root (its package.json is there).
func (b Bundle) appRoot() string { return b.Root }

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

// Side is Live for a copy of the app that runs BESIDE the app in use ("Cookrew
// MyGo", identifier …app.side): a release-shaped daemon, on the person's own
// environment (HOME stays theirs, so the agents keep their logins, git and ssh),
// with everything that would otherwise be shared made its own:
//
//	userData        base/userdata            Chromium's, and first-run, as the app in use has
//	COOKREW_HOME    base/cookrew             account, session, machine keys, workspaces,
//	                                         the agents' registry, caller keys, the socket
//	terminals       COOKREW_MULTIPLEXER=direct  its panes are its daemon's children: no
//	                                         herdr server at all (below)
//	HERDR_SOCKET_PATH base/herdr/cookrew.sock  should anything still ask herdr, never the
//	                                         live server (herdr-session-claim.ts: 56 panes once)
//	ports           its own phone ports      the app in use holds 8639 and 8643
//
// No herdr, as host-claim.ts asks of any run beside the owner. Its own socket did not
// make the side copy's herdr its own: herdr keeps a session's state by the session's
// name under HOME (~/.config/herdr/sessions/cookrew), which the side copy shares
// (herdr-host-multiplexer.ts · HerdrHostOptions.session). On 12-03 each side copy's
// server came up holding the app in use's panes — 24 to 27 login shells in its
// project folders — wrote its snapshots beside the app in use's, and, daemonized,
// outlived the copy that started it, until the Mac had no pseudo-terminal left.
//
// base is the copy's own folder, ~/Library/Application Support/cookrew-side.
func (b Bundle) Side(base string) (Options, error) {
	o, err := b.Live()
	if err != nil {
		return o, err
	}
	o.UserData = filepath.Join(base, "userdata")
	o.Env = append(o.Env,
		"COOKREW_HOME="+filepath.Join(base, "cookrew"),
		"COOKREW_MULTIPLEXER=direct",
		"HERDR_SOCKET_PATH="+filepath.Join(base, "herdr", "cookrew.sock"),
		"COOKREW_MOBILE_PORT="+strconv.Itoa(sideMobilePort),
		"COOKREW_MOBILE_HTTPS_PORT="+strconv.Itoa(sideMobilePort+4),
	)
	return o, nil
}

// The side copy's phone ports: the app in use's (mobile-ports.ts · 8639, 8643) plus ten.
const sideMobilePort = 8649

// Live is the bundle's daemon as the app in use: the user's own environment,
// the userData the Electron app kept (LiveUserData, so workspaces, keys and grants
// carry over), and COOKREWD_RELEASE, which the daemon accepts only from inside a
// bundle.
func (b Bundle) Live() (Options, error) {
	userData, err := LiveUserData()
	if err != nil {
		return Options{}, err
	}
	return Options{
		Runtime:  b.Runtime,
		Entry:    b.Entry,
		UserData: userData,
		Dir:      b.Resources,
		Env:      []string{"COOKREWD_RELEASE=1", "COOKREWD_APP_ROOT=" + b.appRoot()},
		Scrub:    true,
	}, nil
}
