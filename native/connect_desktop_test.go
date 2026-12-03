//go:build !js

package main

import (
	"os"
	"testing"
)

// A -sandbox run's lock is its own before connect has read a flag: main asks for
// the lock first, and an unread -sandbox took "Cookrew" and quit beside the app in use.
func TestSandboxLockBeforeConnect(t *testing.T) {
	saved := os.Args
	defer func() { os.Args = saved; *baseFlag = "" }()
	*baseFlag = ""
	os.Args = []string{"Cookrew", "-sandbox", "/tmp/crn-lock"}
	if got := lockName(); got != "Cookrew sandbox crn-lock" {
		t.Fatalf("lock %q", got)
	}
}

// AppKit's own arguments around this app's flags: the flags are read, the app goes on.
func TestFlagsBesideAppKits(t *testing.T) {
	saved := os.Args
	defer func() { os.Args = saved; *baseFlag, *portFlag = "", 18649 }()
	os.Args = []string{"Cookrew", "-ApplePersistenceIgnoreState", "YES", "-sandbox", "/tmp/crn-x", "-NSDocumentRevisionsDebugMode", "YES", "-port", "18751"}
	parseFlags()
	if *baseFlag != "/tmp/crn-x" || *portFlag != 18751 {
		t.Fatalf("sandbox %q port %d", *baseFlag, *portFlag)
	}
}
