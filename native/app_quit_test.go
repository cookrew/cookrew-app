package main

import "testing"

// "Quit Cookrew" is the stopped sheet's one way out. Wired beside the updater, which only the
// Mac has, it was nil on Windows and Linux, and the press did nothing (owner 12-25).
func TestEveryDesktopCanQuitFromTheStoppedSheet(t *testing.T) {
	for _, goos := range []string{"darwin", "windows", "linux"} {
		if appQuit(goos) == nil {
			t.Errorf("%s: Quit Cookrew does nothing", goos)
		}
	}
	if appQuit("js") != nil {
		t.Error("a browser's page has no app to quit")
	}
}
