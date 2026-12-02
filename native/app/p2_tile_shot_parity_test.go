package app

import (
	"context"
	"image"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// p2StillSource is the reference's bridge whose snapshot of rr-browser is
// parity/ref-fixture/p2-tile-still.png (ref-p2.mjs · patches.tileshot).
type p2StillSource struct {
	p2DeskSource
	still []byte
}

func (p p2StillSource) BrowserStill(_ context.Context, id string) ([]byte, error) {
	if id == "rr-browser" {
		return p.still, nil
	}
	return nil, nil
}

// TestP2WorkspaceTileShot is zoom/WorkspaceTileShot.tsx: the workspaces stop
// with Release notes in front of Release Room's deck, its still in the sheet
// under the page's bar (.dm-page.shot: object-fit cover from the top), against
// parity/ref/p2-tileshot.png. The still is rr-browser's own page (release-notes.html at 1280×800).
func TestP2WorkspaceTileShot(t *testing.T) {
	still, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p2-tile-still.png"))
	if err != nil {
		t.Fatal(err)
	}
	s, settle := p6Store(t, StopWorkspaces)
	s.src = p2StillSource{s.src.(p2DeskSource), still}
	// rr-browser last on the board: the deck, newest first, holds it in front (as the patch does).
	nodes := s.Workspace.Nodes
	i := slices.IndexFunc(nodes, func(c Card) bool { return c.ID == "rr-browser" })
	if i < 0 {
		t.Fatal("no rr-browser on the board")
	}
	n := nodes[i]
	s.Workspace.Nodes = append(append(slices.Clone(nodes[:i]), nodes[i+1:]...), n)
	p2Draw(t, s, settle, "tileshot", image.Rect(340, 340, 545, 535), 4.5, 0.06)
	// The still under the bar, and the pocket that names the front sheet.
	p2Crop(t, "tileshot", image.Rect(346, 362, 530, 512), "still", 4.5, 0.06)
	p2Crop(t, "tileshot", image.Rect(316, 514, 574, 545), "pocket", 4.5, 0.06)
}
