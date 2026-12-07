//go:build windows

package app

import (
	"strings"
	"testing"
)

// On Windows each stack ends in Windows' fallbacks, in order, before its
// generic family (fonts_stacks_windows.go).
func TestW3FontStacksOnWindows(t *testing.T) {
	// The app's own stacks; a skin's faces are the renderer's data (TestSkinLookOracle) and take
	// Windows' own fallback for what they lack (native/FEATURE-GAPS.md W-P4).
	for _, stack := range []string{Serif, Sans} {
		if !w3InOrder(stack, "Microsoft YaHei UI", "Segoe UI Emoji") {
			t.Errorf("%q lacks Windows' fallbacks in order", stack)
		}
	}
	if !w3InOrder(Sans, "Inter", "Segoe UI", "Microsoft YaHei UI", "Segoe UI Emoji", "sans-serif") {
		t.Errorf("Sans %q", Sans)
	}
	for _, stack := range []string{Mono, p7UIMono} {
		if !w3InOrder(stack, "Consolas", "Microsoft YaHei UI", "Segoe UI Emoji", "monospace") || strings.Contains(stack, "Segoe UI,") {
			t.Errorf("monospaced %q", stack)
		}
	}
}

// The fallbacks are the faces drawn: Chinese in every stack is Microsoft YaHei
// UI's, whatever the runner's locale, an emoji Segoe UI Emoji's, and Latin
// stays the renderer's Inter and JetBrains Mono.
func TestW3FontsDrawnOnWindows(t *testing.T) {
	if !w3Installed("Segoe UI", "Microsoft YaHei UI", "Segoe UI Emoji") {
		t.Skip("this Windows lacks Segoe UI, Microsoft YaHei UI or Segoe UI Emoji")
	}
	han := []string{"SimSun", "Yu Gothic UI", "Malgun Gothic", "DengXian", "Segoe UI"}
	for _, c := range []struct {
		text, stack, want string
		among             []string
	}{
		{"Hello, world", Sans, "Inter", []string{"Segoe UI", "Arial", "Times New Roman"}},
		{"func main()", Mono, "JetBrains Mono", []string{"Consolas", "Courier New"}},
		{"你好，世界", Sans, "Microsoft YaHei UI", han},
		{"你好，世界", Serif, "Microsoft YaHei UI", han},
		{"你好，世界", Mono, "Microsoft YaHei UI", han},
		{"😀👍", Sans, "Segoe UI Emoji", []string{"Segoe UI Symbol", "Segoe UI"}},
	} {
		var among []string
		for _, f := range c.among {
			if w3Installed(f) {
				among = append(among, f)
			}
		}
		w3CheckFace(t, c.text, c.stack, c.want, among)
	}
}

// w3InOrder reports whether stack names every face, in this order.
func w3InOrder(stack string, faces ...string) bool {
	at := 0
	for _, f := range faces {
		i := strings.Index(stack[at:], f)
		if i < 0 {
			return false
		}
		at += i + len(f)
	}
	return true
}
