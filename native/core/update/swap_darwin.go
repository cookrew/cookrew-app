package update

import (
	"syscall"

	"golang.org/x/sys/unix"
)

// swapPaths exchanges a and b in one step: neither name is ever missing.
func swapPaths(a, b string) error { return unix.RenamexNp(a, b, unix.RENAME_SWAP) }

func detached() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setsid: true} }
