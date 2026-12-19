//go:build !js

package main

import (
	"context"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Telegram on the phone (owner 12-19): signed in on the Mac's card, its sign-in
// page on the phone, since Telegram Web keeps its auth keys in localStorage.

// storageMac is a Mac whose card's page keeps its sign-in in localStorage.
type storageMac struct {
	*chrome
	storage *source.PageStorage
}

func (m *storageMac) CardStorage(context.Context, string) (*source.PageStorage, error) {
	return m.storage, nil
}

// seedHost is a phone's window: its views run a script at document start.
type seedHost struct {
	*fakeHost
	mu       sync.Mutex
	preloads []string
}

func (h *seedHost) NewSeededView(card, preload string) (nativeView, error) {
	h.mu.Lock()
	h.preloads = append(h.preloads, preload)
	h.mu.Unlock()
	return h.fakeHost.NewView(card)
}

func TestAPhonesCardViewStartsWithTheMacPagesStorage(t *testing.T) {
	q := uiQueue{ch: make(chan func(), 64)}
	host := &seedHost{fakeHost: &fakeHost{name: "phone", q: q}}
	set := newNativeSet(t.Context(), func() nativeHost { return host })
	mac := &storageMac{chrome: &chrome{}, storage: &source.PageStorage{Origin: "https://web.telegram.org", Items: [][2]string{{"user_auth", `{"dcID":2}`}}}}
	ui.Render(func(c *ui.Context) {
		set.Show(c, app.NativeCard{ID: "tg", URL: "https://web.telegram.org/k/", Cookies: mac}, 390, 700, 0, false, func() {})
	}, 390, 700, 1)
	q.drainUntil(t, "tg's view made", func() bool { p := set.pages["tg"]; return p != nil && p.view != nil })
	host.mu.Lock()
	defer host.mu.Unlock()
	if len(host.preloads) != 1 || !strings.Contains(host.preloads[0], `"o":"https://web.telegram.org"`) || !strings.Contains(host.preloads[0], "user_auth") {
		t.Fatalf("the view did not start with the page's storage: %q", host.preloads)
	}
}

func TestNoStorageNoSeed(t *testing.T) {
	if seedScript(nil) != "" || seedScript(&source.PageStorage{Origin: "https://a.io"}) != "" {
		t.Fatal("a seed with nothing to write")
	}
}

// The script itself, in a page's shape: written on its origin, once per tab, never on another.
func TestTheSeedWritesItsOriginOncePerTab(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	script := seedScript(&source.PageStorage{Origin: "https://web.telegram.org", Items: [][2]string{{"user_auth", `{"dcID":2}`}, {"k", "</script> "}}})
	page := `
const mem = () => { const m = new Map(); return { getItem: (k) => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), m } }
const run = (origin, ls, ss) => { globalThis.location = { origin }; globalThis.localStorage = ls; globalThis.sessionStorage = ss; eval(SCRIPT) }
const ls = mem(), ss = mem()
run('https://web.telegram.org', ls, ss)
const first = ls.getItem('user_auth') + '|' + ls.getItem('k')
ls.setItem('user_auth', 'page')
run('https://web.telegram.org', ls, ss)
const other = mem()
run('https://evil.io', other, mem())
console.log(first, ls.getItem('user_auth'), other.m.size)
`
	out, err := exec.Command(node, "-e", "const SCRIPT = "+jsString(script)+";"+page).CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v %s", err, out)
	}
	if got := strings.TrimSpace(string(out)); got != "{\"dcID\":2}|</script>  page 0" {
		t.Fatalf("seeded %q", got)
	}
}

// jsString quotes s as a JavaScript string literal.
func jsString(s string) string {
	r := strings.NewReplacer(`\`, `\\`, "`", "\\`", "$", `\$`)
	return "`" + r.Replace(s) + "`"
}
