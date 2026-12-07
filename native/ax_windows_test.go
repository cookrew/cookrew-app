//go:build windows

package main

import (
	"os"
	"testing"
)

// On Windows, may this app drive the screen is whether it can inject input
// (ax_windows.go): asking raises nothing and answers the same.
func TestAccessibilityOnWindowsIsWhetherInputLands(t *testing.T) {
	trusted := accessibilityTrusted()
	if asked := accessibilityAsk(); asked != trusted {
		t.Errorf("asking answered %v, the plain question %v", asked, trusted)
	}
	t.Logf("input from this process lands on the screen: %v", trusted)
	// The runner's session is interactive (windows open there and are pictured):
	// a process in it is on the visible window station.
	if os.Getenv("GITHUB_ACTIONS") == "true" && !trusted {
		t.Error("on the runner's interactive desktop this process should be able to inject input")
	}
}
