package main

import "testing"

// A QA run (FEATURE-GAPS · "sandbox runs hidden") asks for its window unshown; only "1" does.
func TestShellHiddenFromTheEnvironment(t *testing.T) {
	for value, want := range map[string]bool{"1": true, "": false, "0": false, "true": false} {
		t.Setenv("COOKREW_SHELL_HIDDEN", value)
		if got := shellHidden(); got != want {
			t.Errorf("COOKREW_SHELL_HIDDEN=%q: hidden %v, want %v", value, got, want)
		}
	}
}
