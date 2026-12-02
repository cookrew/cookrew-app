//go:build !js

package main

import (
	"os"
	"testing"
)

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
