//go:build !js

package main

import (
	"os"
	"path/filepath"
	"testing"
)

// A bundle says it is the side copy by its identifier; the app in use never is,
// so both can run at once with their own userData (connect_desktop.go · side).
func TestSideBundleByItsIdentifier(t *testing.T) {
	write := func(id string) string {
		dir := t.TempDir()
		if err := os.MkdirAll(filepath.Join(dir, "Contents"), 0o755); err != nil {
			t.Fatal(err)
		}
		plist := "<plist><dict><key>CFBundleIdentifier</key>\n\t<string>" + id + "</string></dict></plist>"
		if err := os.WriteFile(filepath.Join(dir, "Contents", "Info.plist"), []byte(plist), 0o644); err != nil {
			t.Fatal(err)
		}
		return filepath.Join(dir, "Contents", "Info.plist")
	}
	if got := plistIdentifier(write("dev.cookrew.app.side")); got != "dev.cookrew.app.side" {
		t.Fatalf("identifier: %q", got)
	}
	if got := plistIdentifier(write("dev.cookrew.app")); got != "dev.cookrew.app" {
		t.Fatalf("identifier: %q", got)
	}
	if plistIdentifier(filepath.Join(t.TempDir(), "missing.plist")) != "" {
		t.Fatal("a missing plist has no identifier")
	}
}
