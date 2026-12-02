//go:build darwin

package crash

import "syscall"

// systemVersion is macOS's product version ("15.1").
func systemVersion() string {
	v, _ := syscall.Sysctl("kern.osproductversion")
	return v
}
