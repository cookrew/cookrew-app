package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// newTestClient is a machine's API client on base, with no credential.
func newTestClient(base string) *api.Client {
	c := api.NewConsole(nil)
	c.Enter(api.Scope{Base: base})
	return c
}

// timeAfterSlow is a wait of sec seconds, longer under the race detector.
func timeAfterSlow(sec int) <-chan time.Time {
	return time.After(time.Duration(sec) * testSlow * time.Second)
}

// THE PAPERCLIP IN A MACHINE THAT IS NOT THIS DEVICE. The desktop's file dialog answers paths
// of this desktop; in another machine entered here they name nothing, and before Host.Wire a
// machine entered on the desktop had no paperclip at all ("this window has none yet") where the
// phone and the console had theirs. Now every such machine has the device's picks read here and
// saved there, and the paths the machine answers go into the draft.

func TestSessionPaperclipInAMachineEnteredOnTheDesktop(t *testing.T) {
	dir := t.TempDir()
	local := filepath.Join(dir, "plan.txt")
	if err := os.WriteFile(local, []byte("ship it on friday"), 0o600); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var saved struct{ name, body string }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/attachments" {
			http.NotFound(w, r)
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		saved.name, saved.body = r.URL.Query().Get("name"), string(b)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"path": "/Users/studio/.cookrew/attachments/plan.txt"})
	}))
	defer srv.Close()

	// The desktop's window: its dialog, and nothing that reads picks for sending.
	desk := &Host{PickFiles: func() ([]string, error) { return []string{local}, nil }}
	window := desk.Stand(Door{Kind: DoorOwn})
	if window.PickFiles == nil || window.PickToSend != nil {
		t.Fatalf("the window's own store: PickFiles %v, PickToSend %v", window.PickFiles != nil, window.PickToSend != nil)
	}
	// A machine entered in it: no path of this desktop goes there, the picks' bytes do.
	guest := window.hostOf().Stand(Door{Kind: DoorMachine, MachineID: "m1", Name: "Studio", Inside: window})
	if guest.PickFiles != nil || guest.PickToSend == nil {
		t.Fatalf("a machine entered on the desktop: PickFiles %v, PickToSend %v", guest.PickFiles != nil, guest.PickToSend != nil)
	}
	client := newTestClient(srv.URL)
	updates := make(chan func(), 16)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	guest.ctx, guest.src, guest.update = ctx, source.GuestMachine(client), func(fn func()) { updates <- fn }
	guest.pickFiles("agent-1")
	for i := 0; i < 2; i++ { // the picks read, then the save's answer
		select {
		case fn := <-updates:
			fn()
		case <-timeAfterSlow(10):
			t.Fatalf("the paperclip never answered (step %d): %q", i, guest.pr.err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if saved.name != "plan.txt" || saved.body != "ship it on friday" {
		t.Fatalf("the machine was sent %q %q", saved.name, saved.body)
	}
	if draft := *guest.promptDraft("agent-1"); !strings.Contains(draft, "/Users/studio/.cookrew/attachments/plan.txt") || strings.Contains(draft, dir) {
		t.Fatalf("the draft holds %q: the machine's path goes in, never this desktop's", draft)
	}
}

// A file the machine would not save is refused in the file's words, before a byte is read or sent.
func TestSessionPaperclipRefusesWhatTheRoadDoesNotCarry(t *testing.T) {
	dir := t.TempDir()
	big := filepath.Join(dir, "film.mov")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(maxAttachmentBytes + 1); err != nil {
		t.Skip("no sparse file here:", err)
	}
	f.Close()
	pick := pickedFromDisk(func() ([]string, error) { return []string{big}, nil })
	if _, err := pick(context.Background()); err == nil || !strings.Contains(err.Error(), "film.mov is ") {
		t.Fatalf("a file over the cap: %v", err)
	}
	if _, err := pickedFromDisk(func() ([]string, error) { return []string{dir}, nil })(context.Background()); err == nil || !strings.Contains(err.Error(), "folder") {
		t.Fatalf("a folder: %v", err)
	}
	// The guest door carries eight megabytes a request: the road says so, in megabytes, not in the door's words.
	guest := source.GuestMachine(newTestClient("http://127.0.0.1:1"))
	if limit := attachLimit(guest); limit >= source.GuestBodyMax || limit < source.GuestBodyMax-128*1024 {
		t.Fatalf("the guest door's attachment limit is %d", limit)
	}
	if limit := attachLimit(&source.Remote{}); limit != maxAttachmentBytes {
		t.Fatalf("a road with no cap of its own stops at %d", limit)
	}
}

// A member's room takes words only: the paperclip says so at the press, on the console and on
// the desktop alike, and opens no picker.
func TestSessionPaperclipInAMembersRoom(t *testing.T) {
	asked := 0
	host := &Host{
		PickFiles:  func() ([]string, error) { asked++; return nil, nil },
		PickToSend: func(context.Context) ([]PickedFile, error) { asked++; return nil, nil },
		Kept:       &console.MemKV{},
	}
	window := host.Stand(Door{Kind: DoorOwn})
	for name, door := range map[string]Door{
		"on the console": {Kind: DoorRoom, Member: &roomMember{owner: "ada"}},
		"on the desktop": {Kind: DoorRoom, Member: &roomMember{owner: "ada"}, Inside: window},
	} {
		room := host.Stand(door)
		room.pickFiles("agent-1")
		if asked != 0 || room.pr.err != errMemberFiles {
			t.Fatalf("a member's room %s: picker asked %d times, said %q", name, asked, room.pr.err)
		}
	}
}
