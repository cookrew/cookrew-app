package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// VIDEOS AND PDFS IN A TURN ARE PICTURES (owner, 2026-12-04): drawn as thumbs with what they are on them (▶ for a
// video, PDF for a PDF), read through the same cache as a screenshot (the daemon hands back QuickLook's picture);
// a tap opens one in a Cookrew browser card at its file:// address, wired to the agent and opened, where a picture
// grows in the bubble.
func TestTurnMediaOpensInABrowser(t *testing.T) {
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
	if made["url"] != "file:///tmp/My%20Rec.mov" || made["name"] != "My Rec.mov" {
		t.Fatalf("the card: %+v", made)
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
	// ... and opened once the update carrying it comes, as the fleet's would.
	ws := s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == "rr-reviewer" {
			ws.Agents[i].Attachments = append(ws.Agents[i].Attachments, FleetAttachment{ID: made["id"].(string), Kind: "browser", Title: "My Rec.mov"})
		}
	}
	pump("the card opened", func() bool { tt.Frame(); return s.item == made["id"] })
	if s.deep.arts.opening != "" {
		t.Errorf("still waiting after it opened: %q", s.deep.arts.opening)
	}
}
