package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

const (
	whyStudio = "00000000-0000-8000-8000-000000000031"
	whyMini   = "00000000-0000-8000-8000-000000000032"
	whyOld    = "00000000-0000-8000-8000-000000000033"
	whyLaptop = "00000000-0000-8000-8000-000000000034"
)

// What each of the four machines says of itself (console.StandingOf).
var whyWords = map[string]string{
	"Studio":  "Studio did not take this browser’s pass. Sign out and in to prove it’s you again.",
	"Mini":    "Open Cookrew on Mini.",
	"Old box": "Update Cookrew on Old box.",
	"Laptop":  "Laptop is signed out. Open Cookrew on it and sign in.",
}

// The machines listed are the ones that cannot be gone into and say why, and that no other part of
// the page speaks for.
func TestConsoleWhyNot(t *testing.T) {
	m := func(id, standing, say string) console.ConsoleMachine {
		return console.ConsoleMachine{Row: console.AccountMachine{ID: id, Name: id, Online: true}, Standing: standing, Say: say}
	}
	dead := m("dead sandbox", "offline", "Not responding since 14:05. Remove it and start a new one.")
	dead.Row.Online, dead.Row.Sandbox = false, &console.SandboxMark{By: "fixture"}
	list := []console.ConsoleMachine{
		m("live", "live", ""), m("reading", "reading", ""), m("locked", "locked", ""),
		m("off", "offline", "Open Cookrew on off."), m("old", "outdated", "Update Cookrew on old."),
		m("pass", "blocked", "pass did not take this browser’s pass."), m("silent", "blocked", "silent is not answering."),
		m("to pair", "blocked", console.SealedOnlyTile), dead, m("wordless", "blocked", ""),
	}
	names := func(notice string) string {
		var out []string
		for _, m := range consoleWhyNot(list, notice) {
			out = append(out, m.Row.ID)
		}
		return strings.Join(out, ", ")
	}
	if got := names(""); got != "off, old, pass, silent" {
		t.Fatalf("the machines that say why: %q", got)
	}
	// The notice over the card says one's words: the card does not say them again.
	if got := names("silent is not answering."); got != "off, old, pass" {
		t.Fatalf("beside a notice that says one's words: %q", got)
	}
}

// whyNotRoad is the registry and four machines, none to go into: Studio's door does not take the
// pass, once it is let answer, and its fleet never comes; Mini is off, Laptop signed out, Old box
// out of date.
type whyNotRoad struct {
	answer chan struct{}
	// rows, when set, are the account's machines in place of the four.
	rows []map[string]any
}

func (r *whyNotRoad) RoundTrip(req *http.Request) (*http.Response, error) {
	route := req.Header.Get(console.RelayRouteHeader)
	path := req.URL.Path
	if route != "" {
		path = "/" + strings.TrimPrefix(route, "/")
	}
	answer := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader([]byte(body))), Request: req}, nil
	}
	switch {
	case path == "/v2/me/desktops":
		list := r.rows
		if list == nil {
			list = []map[string]any{
				{"id": whyStudio, "name": "Studio", "online": true, "appVersion": "0.8.405", "profile": map[string]any{"os": "darwin"}},
				{"id": whyMini, "name": "Mini", "online": false, "appVersion": "0.8.405", "profile": map[string]any{"os": "darwin"}},
				{"id": whyOld, "name": "Old box", "online": true, "appVersion": "0.5.2"},
				{"id": whyLaptop, "name": "Laptop", "online": false, "signedIn": false, "appVersion": "0.8.405", "profile": map[string]any{"os": "darwin"}},
			}
		}
		rows, _ := json.Marshal(list)
		return answer(200, string(rows))
	case route != "" && strings.Contains(path, "pair"):
		select {
		case <-r.answer:
			return answer(401, `{"outcome":"regrant"}`)
		case <-req.Context().Done():
			return nil, req.Context().Err()
		}
	case route != "" && strings.HasPrefix(path, "/api/fleet"):
		<-req.Context().Done()
		return nil, req.Context().Err()
	}
	return answer(404, `{"error":"not here"}`)
}

// whyPage is a console past its gate, on a page or in the phone app, over whyNotRoad.
type whyPage struct {
	a       *ConsoleApp
	tt      *ui.Tester
	w, h    int
	ctx     context.Context
	updates chan func()
}

func newWhyPage(t *testing.T, road *whyNotRoad, w, h int, phone bool, last string) *whyPage {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second*testSlow)
	t.Cleanup(cancel)
	kept, devs := &console.MemKV{}, &console.MemDevices{}
	dev, err := devs.Mint("phone", "Fixture")
	if err != nil {
		t.Fatal(err)
	}
	exp, id := time.Now().Add(10*time.Hour).UnixMilli(), dev.Payload().ID
	body, _ := json.Marshal(map[string]any{"token": "fixture-session", "exp": exp, "username": "fixture", "deviceId": id})
	_ = kept.Set(console.SessionKey, string(body))
	body, _ = json.Marshal(map[string]any{"grant": "fixture-grant", "exp": exp, "deviceId": id})
	_ = kept.Set(console.GrantKey, string(body))
	if last != "" {
		_ = kept.Set(phoneLastMachineKey, last)
	}
	p := &whyPage{w: w, h: h, ctx: ctx, updates: make(chan func(), 512)}
	p.a = NewConsoleApp(console.New(console.Platform{Config: console.Config{APIOrigin: "http://fixture.invalid", AuthOrigin: "http://fixture.invalid"}, Kept: kept, Pending: &console.MemKV{}, Devices: devs,
		Router: console.NewMemRouter(console.DevicesRoute), Client: &http.Client{Transport: road}}))
	prefs := ui.Preferences{TextScale: 1, ReduceMotion: true}
	if phone {
		p.a.Native = &phoneNative{fakeNative: fakeNative{ready: true}}
		prefs.AnyPointer = ui.PointerCoarse
	}
	if last == "" {
		// Gone to by itself a moment ago: the app does not go to it again, and the level's read asks it first.
		p.a.autoTried = map[string]time.Time{whyStudio: time.Now()}
	}
	p.a.Run(ctx, func(fn func()) {
		select {
		case p.updates <- fn:
		case <-ctx.Done():
		}
	})
	p.tt = ui.NewTester(p.a.View, w, h)
	p.tt.SetPreferences(prefs)
	return p
}

func (p *whyPage) until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for !ok() {
		select {
		case fn := <-p.updates:
			fn()
		case <-time.After(10 * time.Millisecond):
		case <-p.ctx.Done():
			t.Fatalf("waiting for %s: the page says %q", what, p.tt.Texts())
		}
		p.tt.Frame()
	}
}

// said holds the page to every machine's words once each, whole and inside the page.
func (p *whyPage) said(t *testing.T) {
	t.Helper()
	for name, words := range whyWords {
		n := 0
		for _, x := range p.tt.Texts() {
			if x == words {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("%s’s words are on the page %d times, not once: %q", name, n, p.tt.Texts())
		}
		if r, _ := p.tt.Find(words); r.W <= 0 || r.X < 0 || r.X+r.W > float32(p.w)+0.5 {
			t.Errorf("%s’s words are not whole inside a page %d wide: %+v", name, p.w, r)
		}
	}
	if !p.tt.HasText("None of your machines can be opened just now.") {
		t.Errorf("the card does not say that none can be opened: %q", p.tt.Texts())
	}
}

// THE PAGE THAT STANDS WHILE NO MACHINE CAN BE GONE INTO SAYS WHY, FOR EACH. It said one sentence for
// them all, so a phone whose computer was asleep, signed out or out of date was told nothing to do;
// and a machine that did not take the pass said so only when the app's own going in was refused
// before the level's read of it was (TestAPhoneThatEntersSaysWhatRefusedIt failed once in a hundred
// runs). The page has two ways in, the console in a browser and the phone app: inside a machine,
// on a desk or another device, its dock says these.
// See postmortem/2027-01-02-none-of-your-machines-can-be-opened-and-not-why.md
func TestTheLandingPageSaysWhyEachMachineCannotBeOpened(t *testing.T) {
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	for name, c := range map[string]struct {
		w     int
		phone bool
	}{"the console in a browser": {1180, false}, "the phone app": {390, true}, "a narrow phone": {320, true}} {
		t.Run(name+", read by the level first", func(t *testing.T) {
			road := &whyNotRoad{answer: make(chan struct{})}
			close(road.answer)
			p := newWhyPage(t, road, c.w, 760, c.phone, "")
			p.until(t, "Studio’s words", func() bool { return p.tt.HasText(whyWords["Studio"]) })
			p.said(t)
			if _, ok := p.tt.Access("Dismiss"); ok {
				t.Errorf("a notice stands, and the app went to no machine: %q", p.tt.Texts())
			}
			for _, label := range []string{"Studio, cannot be opened", "Mini, cannot be opened", "Old box, cannot be opened", "Laptop, cannot be opened"} {
				if _, ok := p.tt.Access(label); !ok {
					t.Errorf("no row %q", label)
				}
			}
		})
		t.Run(name+", refused at the door first", func(t *testing.T) {
			road := &whyNotRoad{answer: make(chan struct{})}
			p := newWhyPage(t, road, c.w, 760, c.phone, whyStudio)
			p.until(t, "the app on its way into Studio", func() bool {
				v, _ := p.a.C.Runtime.State()
				return v.Kind == "entering" && v.Machine == whyStudio
			})
			close(road.answer)
			// The notice says Studio's words, and the level has read the same of it (no key opens it
			// any more): they are on the page once, not twice.
			p.until(t, "the refusal, as the notice and as the level read it", func() bool {
				_, notice := p.tt.Access("Dismiss")
				return notice && p.tt.HasText("None of your machines can be opened just now.")
			})
			p.said(t)
			if _, ok := p.tt.Access("Studio, cannot be opened"); ok {
				t.Errorf("Studio’s row stands beside the notice that says its words: %q", p.tt.Texts())
			}
			// The notice put away, the card still says why.
			if err := p.tt.Click("Dismiss"); err != nil {
				t.Fatal(err)
			}
			p.until(t, "Studio’s row", func() bool {
				_, row := p.tt.Access("Studio, cannot be opened")
				return row
			})
			p.said(t)
			if _, ok := p.tt.Access("Dismiss"); ok {
				t.Errorf("the notice still stands: %q", p.tt.Texts())
			}
		})
	}
}

// A CARD TALLER THAN THE WINDOW IS READ TO ITS END. The page did not scroll: with a row for each
// machine, an account of many had its last rows and New device under the window's edge.
func TestTheLandingPageScrollsToItsLastMachine(t *testing.T) {
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	var rows []map[string]any
	for i := 1; i <= 12; i++ {
		rows = append(rows, map[string]any{"id": fmt.Sprintf("00000000-0000-8000-8000-0000000001%02d", i), "name": fmt.Sprintf("Mac %d", i),
			"online": false, "appVersion": "0.8.405", "profile": map[string]any{"os": "darwin"}})
	}
	for name, c := range map[string]struct {
		w, h  int
		phone bool
	}{"the console in a browser": {1180, 600, false}, "the phone app": {390, 640, true}} {
		t.Run(name, func(t *testing.T) {
			road := &whyNotRoad{answer: make(chan struct{}), rows: rows}
			p := newWhyPage(t, road, c.w, c.h, c.phone, "")
			p.until(t, "the first machine’s words", func() bool { return p.tt.HasText("Open Cookrew on Mac 1.") })
			const key = "＋ New device"
			inside := func(words string) bool {
				r, ok := p.tt.Find(words)
				return ok && r.Y >= HeaderH && r.Y+r.H <= float32(c.h)+0.5
			}
			if inside(key) {
				t.Fatalf("the card fits a window %d high: the walk needs more machines", c.h)
			}
			x, y := float32(c.w)/2, float32(c.h)/2
			for i := 0; i < 12 && !inside(key); i++ {
				if c.phone {
					p.tt.FingerDown(x, y+200)
					p.tt.FingerMove(x, y)
					p.tt.FingerMove(x, y-200)
					p.tt.FingerUp(x, y-200)
				} else {
					p.tt.Scroll(x, y, 0, 300)
				}
				p.tt.Advance(time.Second)
				p.tt.Frame()
			}
			if !inside(key) || !inside("Open Cookrew on Mac 12.") {
				r, _ := p.tt.Find(key)
				t.Fatalf("New device stays at %+v in a window %d high, the last machine inside: %v", r, c.h, inside("Open Cookrew on Mac 12."))
			}
			// The bar stays where it was: the account's menu is still at the top.
			if r, ok := p.tt.Find("FI"); !ok || r.Y+r.H > HeaderH {
				t.Errorf("the bar went with the page: %+v", r)
			}
		})
	}
}
