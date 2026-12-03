package daemon

import (
	"os"
	"path/filepath"
	"runtime"
)

// RuntimeEnv names the Node a checkout's daemon runs on in the real-daemon tests,
// when it is not the checkout's Electron (in node mode, as it has always been).
// The shipped bundle's daemon runs on a plain node (scripts/mygo-graft.cjs puts it at
// Contents/MacOS/cookrewd); pointing this at one checks the daemon the way it ships:
//
//	COOKREW_E2E_RUNTIME=/path/to/node COOKREW_NATIVE_E2E=1 go test ./core/daemon
const RuntimeEnv = "COOKREW_E2E_RUNTIME"

// CheckoutRuntime is the runtime for a checkout's daemon: RuntimeEnv when set, else
// the checkout's own Electron binary (in node mode). On Windows the runners set
// RuntimeEnv to Node 24.19.0 win-x64, the runtime the shipped app will carry.
func CheckoutRuntime(repo string) string {
	if r := os.Getenv(RuntimeEnv); r != "" {
		return r
	}
	dist := filepath.Join(repo, "node_modules", "electron", "dist")
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(dist, "Electron.app", "Contents", "MacOS", "Electron")
	case "windows":
		return filepath.Join(dist, "electron.exe")
	default:
		return filepath.Join(dist, "electron")
	}
}
