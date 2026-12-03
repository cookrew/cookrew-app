package daemon

import (
	"os"
	"path/filepath"
)

// RuntimeEnv names the Node a checkout's daemon runs on in the real-daemon tests,
// when it is not the checkout's Electron (in node mode, as it has always been).
// The shipped bundle's daemon runs on a plain node (scripts/mygo-graft.cjs puts it at
// Contents/MacOS/cookrewd); pointing this at one checks the daemon the way it ships:
//
//	COOKREW_E2E_RUNTIME=/path/to/node COOKREW_NATIVE_E2E=1 go test ./core/daemon
const RuntimeEnv = "COOKREW_E2E_RUNTIME"

// CheckoutRuntime is the runtime for a checkout's daemon: RuntimeEnv when set, else
// the checkout's own Electron binary.
func CheckoutRuntime(repo string) string {
	if r := os.Getenv(RuntimeEnv); r != "" {
		return r
	}
	return filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
}
