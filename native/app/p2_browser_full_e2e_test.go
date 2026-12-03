//go:build !js

package app

import (
	"context"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE BROWSER CARD'S FULL VIEW ON THE DESKTOP (owner, 2026-12-02 21:59: "can't
// be used"), against a real cookrewd with its headless Chrome engine, driven by
// the Tester the way a person does it: open the card from the artifacts, see the
// page, click it, type, scroll, go full screen and back with Esc, and leave.
func TestP2BrowserFullViewAgainstRealCookrewd(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only")
	}
	if _, err := os.Stat("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); err != nil {
		t.Skip("no Chrome for the engine")
	}
	repo, _ := filepath.Abs("../..")
	// Registered before guestDaemon's own, so it runs after them: once the leash
	// has dropped and cookrewd has exited, none of the card's Chrome may be left.
	var base string
	t.Cleanup(func() {
		if base != "" {
			p2NoChromeLeft(t, base)
		}
	})
	owner, dir := guestDaemon(t, repo, 18699, []string{"COOKREW_INTERACTIVE_BROWSER=1"}, nil)
	base = dir
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second*testSlow)
	defer cancel()
	// The page says what reached it in its own title (click, typed-…, scroll), and
	// the test reads that title from the card's own Chrome over its DevTools port:
	// the receipt is the page's, not the view's idea of what it sent.
	page := "data:text/html," + url.PathEscape(`<title>ready</title><body style="margin:0;height:300vh">
<button style="position:fixed;inset:0;width:100%;height:100%;opacity:.2" onclick="document.title='click';entry.focus()">Focus</button>
<input id="entry" oninput="document.title='typed-'+this.value" style="position:absolute;width:1px">
<script>addEventListener('scroll',()=>{document.title='scroll'},{once:true})</script>`)
	tab := map[string]any{"id": "t1", "url": page, "title": ""}
	if _, err := owner.AddNode(ctx, map[string]any{"kind": "browser", "id": "p2-full", "name": "Full QA", "url": page,
		"tabs": []any{tab}, "activeTabId": "t1", "position": map[string]any{"x": 0, "y": 0}, "size": map[string]any{"width": 720, "height": 560}}); err != nil {
		t.Fatal(err)
	}
	updates := make(chan func(), 512)
	s := &Store{}
	s.Run(ctx, owner, func(fn func()) { updates <- fn })
	view := ui.NewTester(s.View, 1180, 760)
	wait := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.NewTimer(45 * time.Second * testSlow)
		defer deadline.Stop()
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(50 * time.Millisecond):
			case <-deadline.C:
				t.Fatalf("waiting for %s: cast=%+v, UI=%q", what, s.cast, view.Texts())
			}
			view.Frame()
		}
	}
	wait("the card on the canvas", func() bool { return s.itemCard("p2-full") != nil })
	s.goStop(StopArtifacts)
	// The stop's cards come in moving (and under -race slowly): a press lands once one stands there.
	wait("the card opened by a press", func() bool {
		if s.first != nil {
			s.first.away = true // the first-run check page, loaded late under -race: stepped past as "Look around first" does
		}
		if s.item != "p2-full" {
			_ = view.Click("browser: Full QA")
		}
		return s.item == "p2-full"
	})
	// Live at the view's own size: the offer made while the engine was cold is made again once attached.
	wait("the page, live at the view's size", func() bool {
		v := s.cast
		return v != nil && v.frame != nil && v.canDrive() && v.w == v.asked.cols && v.h == v.asked.rows
	})
	// Full screen: the page takes the window's size and stays drivable; Esc comes back to the card.
	if err := view.Click("Full screen"); err != nil {
		t.Fatal(err)
	}
	wait("full screen, live", func() bool {
		v := s.cast
		_, out := view.Find("Exit full screen")
		return out && v != nil && v.canDrive() && v.w == v.asked.cols
	})
	pageBox, ok := view.Find("Full QA's page")
	if !ok {
		t.Fatal("missing the full-screen page")
	}
	awaitEvent := func(title string) {
		t.Helper()
		wait("the page's own receipt "+title, func() bool { return p2PageTitle(base) == title })
	}
	awaitEvent("ready")
	x, y := pageBox.X+pageBox.W/2, pageBox.Y+pageBox.H/2
	view.ClickAt(x, y)
	awaitEvent("click")
	view.Type("hi")
	awaitEvent("typed-hi")
	view.Wheel(x, y, 0, 160)
	awaitEvent("scroll")
	view.Key(0, ui.KeyEscape)
	wait("the card again, live", func() bool {
		_, ok := view.Find("Full screen")
		return ok && s.item == "p2-full" && s.cast != nil && s.cast.canDrive() && s.cast.w == s.cast.asked.cols
	})
	// D-P2-2: the engine's cold start must not have written its initial
	// about:blank over the card's address (headless-chrome.ts · observedUrl).
	card := s.itemCard("p2-full")
	if card == nil || card.URL != page || len(card.Tabs) != 1 || card.Tabs[0].URL != page {
		t.Fatalf("the card's address changed under a cold start: %+v", card)
	}
}

// p2PageTitle is the title of the card's page, read from its headless Chrome
// (the profile's DevToolsActivePort) by node's own WebSocket: "" until it answers.
func p2PageTitle(base string) string {
	port, err := os.ReadFile(filepath.Join(base, "userdata", "interactive-browser", "p2-full", "DevToolsActivePort"))
	if err != nil {
		return ""
	}
	first, _, _ := strings.Cut(string(port), "\n")
	script := `const p=process.argv[1];const l=await (await fetch('http://127.0.0.1:'+p+'/json/list')).json();const t=l.find(x=>x.type==='page');const w=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>w.onopen=r);w.onmessage=e=>{console.log(JSON.parse(e.data).result?.result?.value??'');process.exit(0)};w.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:'document.title',returnByValue:true}}));setTimeout(()=>process.exit(1),3000)`
	out, err := exec.Command("node", "--input-type=module", "-e", script, strings.TrimSpace(first)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
