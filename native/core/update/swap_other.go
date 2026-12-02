//go:build !darwin && !js

package update

import (
	"errors"
	"syscall"
)

// Only macOS bundles install themselves here; Windows and Linux keep the release page.
func swapPaths(a, b string) error { return errors.New("update: swapping is macOS only") }

func detached() *syscall.SysProcAttr { return nil }
