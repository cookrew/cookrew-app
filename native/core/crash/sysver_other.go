//go:build !darwin && !windows && !js

package crash

// systemVersion: only macOS answers it here; elsewhere the SDK's own os context says the kernel.
func systemVersion() string { return "" }
