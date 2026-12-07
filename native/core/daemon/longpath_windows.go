//go:build windows

package daemon

import (
	"strings"

	"golang.org/x/sys/windows"
)

// longPath is p with every 8.3 short name spelled out (C:\Users\RUNNER~1 becomes
// C:\Users\runneradmin); p itself when it is not there or has none. The daemon
// must never see a short name: libuv's fs.watch aborts the process on one
// (src/win/fs-event.c: Assertion failed: !_wcsnicmp(filename, dir, dirlen)), and
// %TEMP% is one wherever the user's name is long or has a space in it — as on
// GitHub's runners, where it first took a real cookrewd down.
func longPath(p string) string {
	w, err := windows.UTF16PtrFromString(p)
	if err != nil {
		return p
	}
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetLongPathName(w, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || n > uint32(len(buf)) {
		return p
	}
	return windows.UTF16ToString(buf[:n])
}

// longTemp spells out TEMP and TMP in a daemon's environment (longPath): a live
// daemon takes the person's own, which is often a short name.
func longTemp(env []string) {
	for i, kv := range env {
		if k, v, ok := strings.Cut(kv, "="); ok && (strings.EqualFold(k, "TEMP") || strings.EqualFold(k, "TMP")) {
			env[i] = k + "=" + longPath(v)
		}
	}
}
