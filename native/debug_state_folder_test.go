//go:build !js

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// A shipped Windows or Linux folder says its version from resources/app/package.json, which
// is below the exe, where appVersion's walk up never looks (0.8.0: About and crash reports
// said no version at all).
func TestFolderVersion(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		t.Skip("a Mac bundle says its version in Info.plist")
	}
	dir := t.TempDir()
	exe, runtimeName := filepath.Join(dir, "cookrew"), "cookrewd"
	if runtime.GOOS == "windows" {
		exe, runtimeName = filepath.Join(dir, "Cookrew.exe"), "cookrewd.exe"
	}
	app := filepath.Join(dir, "resources", "app")
	os.MkdirAll(filepath.Join(app, "out", "daemon"), 0o755)
	os.WriteFile(filepath.Join(app, "out", "daemon", "index.js"), nil, 0o644)
	os.WriteFile(exe, nil, 0o755)
	if v := folderVersion(exe); v != "" {
		t.Fatalf("no runtime beside the exe, and a version: %q", v)
	}
	os.WriteFile(filepath.Join(dir, runtimeName), []byte("node"), 0o755)
	os.WriteFile(filepath.Join(app, "package.json"), []byte(`{"name":"cookrew","version":"0.8.0"}`), 0o644)
	if v := folderVersion(exe); v != "0.8.0" {
		t.Fatalf("folder version %q, want 0.8.0", v)
	}
	os.WriteFile(filepath.Join(app, "package.json"), []byte(`{"name":"other","version":"9.9.9"}`), 0o644)
	if v := folderVersion(exe); v != "" {
		t.Fatalf("another package's version taken: %q", v)
	}
}
