package app

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// EVERY TEXT INPUT GIVES UP A COMPOSITION THE USER DID NOT CONFIRM (p5_ime.go):
// a field made straight from MyGo's ui.TextInput…/ui.TextArea… commits the
// input method's preedit when the focus leaves ("QA ws" created as "QA w s").
// Lanes add fields in parallel — the crash sheet's note came in that way after
// the wrappers landed — so the rule is checked on the source, not remembered.
func TestEveryTextInputIsMadeThroughTheIMEWrappers(t *testing.T) {
	direct := regexp.MustCompile(`\bui\.(TextInputBase|TextInput|TextAreaBase|TextArea)\(`)
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var found []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "p5_ime.go" {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(b), "\n") {
			if direct.MatchString(line) {
				found = append(found, fmt.Sprintf("%s:%d", f, i+1))
			}
		}
	}
	if len(found) > 0 {
		t.Fatalf("made straight from MyGo, not through imeTextInput…/imeTextArea… (p5_ime.go): %v", found)
	}
}
