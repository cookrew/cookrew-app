//go:build !js

package app

import "runtime"

// defaultKeysGOOS: a native build has its platform's keys.
func defaultKeysGOOS() string { return runtime.GOOS }
