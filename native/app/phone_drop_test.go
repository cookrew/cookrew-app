package app

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/egoist/mygo/transfer"
)

// DROPS OF OTHER APPS ON A PHONE (owner 12-09, S24: words and pictures dragged in from
// another app reached nothing). The phone's drag and drop (MyGo's Android OnDragListener,
// iOS UIDropInteraction) hands the app words and copies of the files it carries, as the
// desktops hand them; the phone layout's targets take them as the console's do on a phone
// (drop-zone.ts on the box, quick-reply.tsx on a card) and as the desktop app does (words
// into a draft, any agent's face). A phone's files are only bytes to its Mac: they are saved there.

// savingSource is the prompt fixture recording what is saved on the agents' machine.
type savingSource struct {
	*promptSource
	mu    sync.Mutex
	saved map[string][]byte
}

func (s *savingSource) SaveAttachment(ctx context.Context, name string, b []byte) (string, error) {
	s.mu.Lock()
	s.saved[name] = append([]byte(nil), b...)
	s.mu.Unlock()
	return s.promptSource.SaveAttachment(ctx, name, b)
}

func (s *savingSource) savedBytes(name string) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saved[name]
}

// phoneDropFile is a copy the phone's host made of a dropped file, as transfer data.
func phoneDropFile(t *testing.T, name string, b []byte) transfer.Data {
	t.Helper()
	p := filepath.Join(t.TempDir(), "mygo-drops", "1", name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	u := (&url.URL{Scheme: "file", Path: filepath.ToSlash(p)}).String()
	return transfer.New(transfer.NewItem(transfer.Bytes(transfer.FileList, []byte(u)), transfer.Bytes(transfer.URIList, []byte(u))))
}

func TestDropsAreBytesOnPhonesAndPages(t *testing.T) {
	for goos, want := range map[string]bool{"android": true, "ios": true, "js": true, "darwin": false, "windows": false, "linux": false} {
		if got := goosDropsAreBytes(goos); got != want {
			t.Errorf("%s: %v, want %v", goos, got, want)
		}
	}
}
