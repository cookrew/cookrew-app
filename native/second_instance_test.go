//go:build !js

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// ONE listener for a second launch. There were two (oneInstance and the window's,
// the same body), so every second launch reached main twice — on the Mac each
// launch that does not go through Launch Services (the executable run again,
// `open -n`), on Windows every click on the app's icon while it runs, and every
// link. 0.7.4 is the first shipped daemon that hears the event at all.
func TestOneListenerForASecondLaunch(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	call := regexp.MustCompile(`\bmygo\.App\.OnSecondInstance\(`)
	var at []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for range call.FindAllIndex(src, -1) {
			at = append(at, f)
		}
	}
	if len(at) != 1 {
		t.Fatalf("mygo.App.OnSecondInstance is called %d times (%q): main hears each second launch that often", len(at), at)
	}
}
