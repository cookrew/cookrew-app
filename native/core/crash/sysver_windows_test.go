//go:build windows

package crash

import (
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The OS context of every report: Windows' own version, three numbers, 10 or later.
func TestSystemVersionOnWindows(t *testing.T) {
	v := systemVersion()
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(v) {
		t.Fatalf("systemVersion() = %q", v)
	}
	if major, _ := strconv.Atoi(strings.SplitN(v, ".", 2)[0]); major < 10 {
		t.Fatalf("Windows %s: older than the app supports, or a compatibility shim's answer", v)
	}
	t.Logf("Windows %s", v)
}
