package source

import "testing"

// The desktop's web view hands its page storage to the card's Chrome (agents
// see the sign-in), and takes none back: a seed would write the Chrome's older
// keys over a signed-in page's (12-20, Telegram).
func TestOwnerSavesPageStorageAndSeedsNone(t *testing.T) {
	var owner any = (*Owner)(nil)
	if _, ok := owner.(CardStorageSave); !ok {
		t.Fatal("the desktop source must hand its web view's storage to the card's Chrome")
	}
	if _, ok := owner.(CardStorage); ok {
		t.Fatal("the desktop source must not seed its web view from the card's Chrome")
	}
}
