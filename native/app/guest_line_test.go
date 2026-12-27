package app

import (
	"net/http"
	"slices"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// doorSource is a world's fixture that tells of its line as the source on its real door does.
type doorSource struct {
	remoteLike
	door *source.Remote
}

func (d doorSource) Via() string  { return d.door.Via() }
func (d doorSource) Held() string { return d.door.Held() }

// doorOf is the source each way in reads through, on the transport that ships: another computer's and a
// sandbox's from a desk through the daemon's doors, a console's and a phone's through their own relay.
func doorOf(sw *sourceWorld, desk *source.Owner) *source.Remote {
	client := api.NewConsole(func() string { return "key" })
	relay := &console.Relay{APIOrigin: "http://127.0.0.1:9", Session: func() string { return "" }, Kept: &console.MemKV{}}
	road, base := http.RoundTripper(keyWatch{relay, func() {}}), relay.Base("studio")
	switch sw.kind {
	case sourceRemote:
		road, base = p6GuestWatch{desk.GuestDoor(), func(string) {}}, source.GuestBase("studio")
	case sourceSandbox:
		road, base = desk.RoomDoor(), source.RoomBase("anvztor", "studio")
	}
	client.HTTP = &http.Client{Transport: road}
	client.Enter(api.Scope{Base: base})
	return source.GuestMachine(client)
}

// The daemon's session to another computer rides a direct line this app carries: the window into that
// computer says so, in the words a phone's Connection page has. No other way in takes the line for its own.
func TestAWindowIntoAnotherComputerSaysItsLine(t *testing.T) {
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		if sw.kind == sourceOwn {
			if sw.s.PathRelayed {
				t.Fatal("this Mac's own window tells a line")
			}
			return
		}
		via := ""
		desk := source.NewOwner()
		door := doorOf(sw, desk)
		sw.s.src, sw.s.Link = doorSource{sw.s.src.(remoteLike), door}, "live"
		says := func(want string) {
			t.Helper()
			sw.settle()
			if v := sw.s.pathView(); v.word != want || v.sentence != p7PathSentences[want] {
				t.Errorf("riding %q the badge says %s, %q; want %s", via, v.word, v.sentence, want)
			}
		}
		says("RELAY") // an app that carries no such lines
		desk.PeerVia = func(machine string) string {
			if machine != "studio" {
				t.Errorf("asked of %q", machine)
			}
			return via
		}
		says("RELAY")
		for _, step := range [][2]string{{"192.168.1.20", "LAN"}, {"100.101.102.103", "TAILNET"}, {"", "RELAY"}} {
			via = step[0]
			if sw.kind != sourceRemote {
				step[1] = "RELAY"
			}
			says(step[1])
		}

		via = "192.168.1.20"
		sw.s.openConnection()
		sw.settle()
		direct := p7PathSentences["LAN"]
		if told := slices.Contains(sw.tt.Texts(), direct); told != (sw.kind == sourceRemote) {
			t.Errorf("the Connection page says %q: %v", direct, told)
		}
	})
}
