package app

import (
	"errors"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// COPY LINK puts the link on the window's clipboard and says COPIED; a refused
// clipboard says so once, under the link, and NEW LINK stays in the sheet.
func TestP7RoomCopyLink(t *testing.T) {
	RegisterFonts()
	d, tt := p7RoomShot(t)
	token := strings.Repeat("k", 43)
	url := "https://console.cookrew.dev/invite#" + token
	d.s.p7RoomUI.Link = &source.RoomInvite{Token: token, URL: url, ExpiresAt: 1796000000000 + 24*3600*1000}
	tt.Frame()
	if err := tt.Click("COPY LINK"); err != nil {
		t.Fatal(err)
	}
	if tt.Clipboard() != url || !tt.HasText("COPIED") || tt.HasText(p7RoomCopyLinkFailed) {
		t.Fatalf("copied: clipboard %q, texts %q", tt.Clipboard(), tt.Texts())
	}

	d.s.p7RoomCopied = false
	tt.SetClipboard("")
	tt.FailClipboard(errors.New("refused"))
	tt.Frame()
	if err := tt.Click("COPY LINK"); err != nil {
		t.Fatal(err)
	}
	said := 0
	for _, one := range tt.Texts() {
		if one == p7RoomCopyLinkFailed {
			said++
		}
	}
	writePNG(t, "../parity/out/p7-room-copy-refused.png", tt.Image())
	if said != 1 || !tt.HasText("NEW LINK") {
		t.Fatalf("refused: said %d times, texts %q", said, tt.Texts())
	}
}
