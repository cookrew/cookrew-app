package app

import (
	"testing"
)

// DROPS OF OTHER APPS ON A PHONE (owner 12-09, S24: words and pictures dragged in from
// another app reached nothing). The phone's drag and drop (MyGo's Android OnDragListener,
// iOS UIDropInteraction) hands the app words and copies of the files it carries, as the
// desktops hand them; the phone layout's targets take them as the console's do on a phone
// (drop-zone.ts on the box, quick-reply.tsx on a card) and as the desktop app does (words
// into a draft, any agent's face). A phone's files are only bytes to its Mac: they are saved there.

func TestDropsAreBytesOnPhonesAndPages(t *testing.T) {
	for goos, want := range map[string]bool{"android": true, "ios": true, "js": true, "darwin": false, "windows": false, "linux": false} {
		if got := goosDropsAreBytes(goos); got != want {
			t.Errorf("%s: %v, want %v", goos, got, want)
		}
	}
}
