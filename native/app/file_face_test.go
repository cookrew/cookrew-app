package app

import (
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func fileCard(id, url string) *Card {
	c := &Card{ID: id, Kind: "browser", URL: url, Tabs: []CardTab{{ID: id + "-t", URL: url}}, ActiveTabID: id + "-t"}
	c.File = &CardFile{Name: "app-release.apk", Size: 52_428_800, Hash: "ab0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd", Mime: "application/vnd.android.package-archive"}
	return c
}

func TestFileCardIsKnownAndItsBytesAreFoundOnThisDisk(t *testing.T) {
	c := fileCard("f1", "file:///Users/x/.cookrew/files/abc/app%20release.apk")
	if !isFileCard(c) {
		t.Fatal("a browser card with file facts is a file card")
	}
	if got := localFileOf(c); got != "/Users/x/.cookrew/files/abc/app release.apk" {
		t.Fatalf("localFileOf = %q", got)
	}
	page := &Card{ID: "b", Kind: "browser", URL: "https://example.com"}
	if isFileCard(page) || localFileOf(page) != "" {
		t.Fatal("a page is no file card")
	}
	other := fileCard("f2", "file://otherhost/x.apk")
	if localFileOf(other) != "" {
		t.Fatal("a file on another host is not on this disk")
	}
}

func TestRailNeverGivesItsCastToAFile(t *testing.T) {
	file := fileCard("f1", "file:///s/a.apk")
	page := &Card{ID: "p1", Kind: "browser", URL: "https://example.com"}
	if got := railFrontID([]*Card{file, page}, ""); got != "p1" {
		t.Fatalf("front = %q, want the page", got)
	}
	if got := railFrontID([]*Card{file, page}, "f1"); got != "p1" {
		t.Fatalf("a tapped file took the cast: %q", got)
	}
	if got := railFrontID([]*Card{file}, ""); got != "" {
		t.Fatalf("a rail of files has no front, got %q", got)
	}
}

func TestFileSizeWords(t *testing.T) {
	for n, want := range map[float64]string{812: "812 B", 4300: "4.2 KB", 52_428_800: "50 MB", 1.4 * 1024 * 1024 * 1024: "1.4 GB"} {
		if got := fileSizeWords(n); got != want {
			t.Errorf("fileSizeWords(%v) = %q, want %q", n, got, want)
		}
	}
}

func TestSaveToDownloadsNeverWritesOverAFile(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	src := filepath.Join(t.TempDir(), "a.apk")
	os.WriteFile(src, []byte("one"), 0o644)
	if err := saveToDownloads(src, "a.apk"); err != nil {
		t.Fatal(err)
	}
	if err := saveToDownloads(src, "a.apk"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a.apk", "a-2.apk"} {
		if b, err := os.ReadFile(filepath.Join(home, "Downloads", name)); err != nil || string(b) != "one" {
			t.Fatalf("%s: %q %v", name, b, err)
		}
	}
}

// TestFileFaceShot draws a file card's face to a PNG when FILE_SHOT names a folder (a look, not a check).
func TestFileFaceShot(t *testing.T) {
	dir := os.Getenv("FILE_SHOT")
	if dir == "" {
		t.Skip("FILE_SHOT not set")
	}
	src := filepath.Join(t.TempDir(), "app-release.apk")
	os.WriteFile(src, []byte("apk"), 0o644)
	card := fileCard("f1", "file://"+src)
	s := &Store{}
	k := InkOf("ink", false)
	tt := ui.NewTester(func(c *ui.Context) { s.fileFace(c, k, card, 320, 240) }, 320, 240)
	f, err := os.Create(filepath.Join(dir, "file-face.png"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, tt.Image()); err != nil {
		t.Fatal(err)
	}
	s.fileSend = &fileSend{card: "f1", phase: "pick", machines: []source.FtpMachine{{ID: "m1", Name: "Studio Mac"}, {ID: "s1", Name: "sandbox-gpu-1"}}}
	picked := ui.NewTester(func(c *ui.Context) { s.fileFace(c, k, card, 320, 240) }, 320, 240)
	g, err := os.Create(filepath.Join(dir, "file-face-send.png"))
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	png.Encode(g, picked.Image())
	if _, ok := picked.Find("sandbox-gpu-1"); !ok {
		t.Fatal("the picker names the account's machines")
	}
	if _, ok := tt.Find("Open"); !ok {
		t.Fatal("the desk's face offers Open")
	}
	if _, ok := tt.Find("Save"); !ok {
		t.Fatal("the desk's face offers Open and Save")
	}
}
