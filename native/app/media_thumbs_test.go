package app

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// VIDEOS AND PDFS IN A TURN ARE PICTURES (owner, 2026-12-04): drawn as thumbs with what they are on them (▶ for a
// video, PDF for a PDF), read through the same cache as a screenshot (the daemon hands back QuickLook's picture);
// a tap opens one in a Cookrew browser card at its file:// address, wired to the agent and opened, where a picture
// grows in the bubble.
func TestTurnMediaOpensInABrowser(t *testing.T) {
	// The player pages go under the user's cache (os.UserCacheDir: $HOME/Library/Caches on a Mac).
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))
	deepMediaPrompt = `Watch /tmp/My\ Rec.mov then read /tmp/report.pdf`
	defer func() { deepMediaPrompt = "" }()
	s, src, pump, cancel := deepStore(t)
	defer cancel()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openFull("rr-reviewer")
	pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	mov := s.deep.pictures.get("path:/tmp/My Rec.mov")
	pdf := s.deep.pictures.get("path:/tmp/report.pdf")
	pump("the media's pictures", func() bool { tt.Frame(); return mov.state == picShown && pdf.state == picShown })
	tt.Frame()
	if !tt.HasText("▶") || !tt.HasText("PDF") {
		t.Fatalf("no badges on the media thumbs: %q", tt.Texts())
	}
	if err := tt.Click("My Rec.mov"); err != nil {
		t.Fatal(err)
	}
	if mov.open {
		t.Error("a video grew in the bubble instead of opening in a browser")
	}
	var made map[string]any
	pump("the browser card", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		for _, n := range src.added {
			if n["kind"] == "browser" {
				made = n
			}
		}
		return made != nil && len(src.wired) > 0
	})
	// A video opens on a player page (Chrome downloads a bare .mov): its own <video> on the file's address.
	cache, _ := os.UserCacheDir()
	sum := sha256.Sum256([]byte("/tmp/My Rec.mov"))
	page := filepath.Join(cache, "cookrew", "players", hex.EncodeToString(sum[:])+".html")
	if made["url"] != fileURL(page) || made["name"] != "My Rec.mov" {
		t.Fatalf("the card: %+v, want the player page %s", made, fileURL(page))
	}
	html, err := os.ReadFile(page)
	if err != nil {
		t.Fatalf("no player page: %v", err)
	}
	if !strings.Contains(string(html), `<video src="file:///tmp/My%20Rec.mov" controls autoplay`) || !strings.Contains(string(html), "<title>My Rec.mov</title>") {
		t.Fatalf("the player page: %s", html)
	}
	src.mu.Lock()
	wired := src.wired[len(src.wired)-1]
	src.mu.Unlock()
	if wired[0] != "rr-reviewer" || wired[1] != made["id"] {
		t.Errorf("wired %v, want rr-reviewer to %v", wired, made["id"])
	}
	// Not opened before the workspace has it (the item view would close on a card it cannot find) ...
	pump("the make answered", func() bool { tt.Frame(); return s.deep.arts.making == "" })
	if s.item == made["id"] {
		t.Fatal("opened before the workspace had the card")
	}
	if s.deep.arts.opening != made["id"] {
		t.Fatalf("not waiting for the card: %q", s.deep.arts.opening)
	}
	// ... and floated over the transcript once the update carrying it comes, as the fleet's would (a tap
	// floats first; ⤢ enlarges: docs/media-cards-2026-12-04.html).
	ws := s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == "rr-reviewer" {
			ws.Agents[i].Attachments = append(ws.Agents[i].Attachments, FleetAttachment{ID: made["id"].(string), Kind: "browser", Title: "My Rec.mov"})
		}
	}
	pump("the card floated", func() bool { tt.Frame(); return s.deep.arts.fl.cards[made["id"].(string)] != nil })
	if s.item != "" {
		t.Errorf("the card opened in full (%q) instead of floating", s.item)
	}
	if s.deep.arts.opening != "" {
		t.Errorf("still waiting after it opened: %q", s.deep.arts.opening)
	}
	// The card it made carries the player's address: a second tap on the video opens it again, no new card.
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: made["id"].(string), Kind: "browser", URL: made["url"].(string)})
	src.mu.Lock()
	before := len(src.added)
	src.mu.Unlock()
	s.openFull("")
	s.openFull("rr-reviewer")
	if len(s.deep.arts.fl.cards) != 0 {
		t.Fatal("the float outlived its full view")
	}
	pump("the transcript again", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	if err := tt.Click("My Rec.mov"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	src.mu.Lock()
	again := len(src.added)
	src.mu.Unlock()
	if again != before || s.deep.arts.fl.cards[made["id"].(string)] == nil {
		t.Errorf("a second tap made %d more cards and floated %v, want the same card %v", again-before, s.deep.arts.fl.order, made["id"])
	}
	// A PDF opens on its own address: Chrome's own viewer shows it.
	s.openFull("")
	s.openFull("rr-reviewer")
	pump("the transcript a third time", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
	tt.Frame()
	if err := tt.Click("report.pdf"); err != nil {
		t.Fatal(err)
	}
	var pdfCard map[string]any
	pump("the PDF's card", func() bool {
		tt.Frame()
		src.mu.Lock()
		defer src.mu.Unlock()
		for _, n := range src.added {
			if n["name"] == "report.pdf" {
				pdfCard = n
			}
		}
		return pdfCard != nil
	})
	if pdfCard["url"] != "file:///tmp/report.pdf" {
		t.Errorf("the PDF's card: %+v", pdfCard)
	}
}
