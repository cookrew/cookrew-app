//go:build !js

package main

import (
	"flag"
	"path/filepath"
	"testing"
)

// A run under -sandbox is its own instance, whatever it was built from: the
// packaged QA copy once took "Cookrew" and exited silently beside the app in
// use (0.7.0), so its window never came up.
func TestInstanceName(t *testing.T) {
	oldRepo, oldBase := *repoFlag, *baseFlag
	defer func() { *repoFlag, *baseFlag = oldRepo, oldBase }()

	cases := []struct{ repo, base, want string }{
		{"", "", "Cookrew"},                         // the app in use
		{"", "/tmp/sb-qa", "Cookrew sandbox sb-qa"}, // a sandbox copy of a bundle
		{"/x/repo", "/tmp/crn-native", "Cookrew sandbox crn-native"},
		{"/x/repo", "", "Cookrew"}, // a checkout's own run (no sandbox): the app in use's name
	}
	for _, c := range cases {
		*repoFlag, *baseFlag = c.repo, c.base
		if got := instanceName(); got != c.want {
			t.Errorf("repo=%q base=%q: %q, want %q", c.repo, c.base, got, c.want)
		}
	}
	_ = flag.CommandLine
}

var _ = filepath.Base
