package app

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// The Side (owner 12-24): on a desk wide enough the chat stays at the left of an artifact in
// full; on a narrower one the Active column is the artifact's alone.
func TestTheChatStaysBesideAnArtifactOnAWideDesk(t *testing.T) {
	const word = "Review the API diff for breaking changes" // a prompt in the chat
	s, tt, settle := mergedDockWorld(t, 1180)
	s.openItem("rr-note")
	for _, w := range []int{1500, 1180} {
		tt.SetSize(w, 860)
		settle()
		if _, ok := tt.Find("Full screen"); !ok {
			t.Fatalf("no artifact at %d", w)
		}
		if !tt.HasText(word) {
			t.Fatalf("no chat beside the artifact at %d: %q", w, tt.Texts())
		}
		if dir := os.Getenv("CHAT_SHOT"); dir != "" {
			writePNG(t, filepath.Join(dir, fmt.Sprintf("side-%d.png", w)), tt.Image())
		}
	}
	tt.SetSize(1000, 760)
	settle()
	if _, ok := tt.Find("Full screen"); !ok {
		t.Fatalf("no artifact at 1000")
	}
	if tt.HasText(word) {
		t.Fatalf("the chat is squeezed beside the artifact at 1000")
	}
}
