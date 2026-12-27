package app

import (
	"reflect"
	"strings"
	"testing"
)

// A path that begins with two separators is a share on another computer on Windows: looking at it reaches out
// to that host. Neither reading of a prompt takes it for a picture, escaped or not.
func TestAPathOnAnotherComputerIsNoPicture(t *testing.T) {
	for _, text := range []string{
		"see //files.example/share/shot.png",
		`see /\/files.example/share/shot.png`,
		"an address without its scheme //cdn.example/x/y.png",
	} {
		if got := readImagePaths(text); len(got) != 0 {
			t.Errorf("readImagePaths(%q) = %v, want none", text, got)
		}
		if got := imagePathTokens([]rune(text)); len(got) != 0 {
			t.Errorf("imagePathTokens(%q) = %v, want none", text, got)
		}
	}
	both := "/tmp/a.png //files.example/share/shot.png"
	if got := readImagePaths(both); !reflect.DeepEqual(got, []string{"/tmp/a.png"}) {
		t.Errorf("readImagePaths(%q) = %v, want the local one alone", both, got)
	}
	for p, want := range map[string]bool{`\\files\share\a.png`: true, `/\files/a.png`: true, "/tmp/a.png": false, `C:\a.png`: false, "/": false} {
		if namesAnotherComputer(p) != want {
			t.Errorf("namesAnotherComputer(%q) = %v, want %v", p, !want, want)
		}
	}
}

// A prompt's picture paths are read once: asked again, as a transcript in view asks on every
// frame, they come without walking the prompt, and they are what a fresh read gives.
func TestImagePathsAreReadOnce(t *testing.T) {
	long := strings.Repeat("review the change in src/main and say what breaks. ", 80)
	for _, text := range []string{
		"",
		"no path here",
		"see /tmp/shot one.png",
		`look at /tmp/a\ b.png and /tmp/c.JPG then /tmp/a\ b.png again`,
		long + " /Users/x/Desktop/shot.png " + long,
		long,
	} {
		want := readImagePaths(text)
		for i := 0; i < 2; i++ {
			if got := imagePathsIn(text); !reflect.DeepEqual(got, want) || got == nil {
				t.Fatalf("imagePathsIn(%.30q) = %v, want %v", text, got, want)
			}
		}
	}
	text := long + " /Users/x/Desktop/shot.png"
	imagePathsIn(text)
	if n := testing.AllocsPerRun(20, func() { imagePathsIn(text) }); n != 0 {
		t.Fatalf("a prompt read before allocated %v times", n)
	}
	// A caller that adds to its list leaves the kept one as it was.
	got := imagePathsIn(text)
	_ = append(got, "/tmp/other.png")
	if again := imagePathsIn(text); len(again) != 1 || again[0] != "/Users/x/Desktop/shot.png" {
		t.Fatalf("the kept list changed: %v", again)
	}
	// Many prompts: the kept ones stay bounded.
	for i := 0; i < imagePathsKept*3; i++ {
		imagePathsIn("/tmp/" + strings.Repeat("a", i%7) + string(rune('a'+i%26)) + strings.Repeat("b", i) + ".png")
	}
	imagePathsRead.Lock()
	n := len(imagePathsRead.of)
	imagePathsRead.Unlock()
	if n > imagePathsKept {
		t.Fatalf("%d prompts kept, more than %d", n, imagePathsKept)
	}
}
