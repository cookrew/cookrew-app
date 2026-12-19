//go:build !js

package main

import (
	"context"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The way back (12-19, native/REMOTE-BROWSER.md): a site signed in on the phone
// that keeps its sign-in in localStorage was still signed out in the Mac's card,
// because only cookies came back. Now the page's storage of its origin does too.

// storageSaver is a Mac that takes a web view's page storage back.
type storageSaver struct {
	*chrome
	mu    sync.Mutex
	saved []source.PageStorage
}

func (m *storageSaver) SaveCardStorage(_ context.Context, _ string, st source.PageStorage) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.saved = append(m.saved, st)
	return nil
}

func (m *storageSaver) count() int { m.mu.Lock(); defer m.mu.Unlock(); return len(m.saved) }

// storageView is a web view whose page answers readStorageJS with answer.
type storageView struct {
	*fakeView
	answer any
}

func (v *storageView) Eval(_ context.Context, js string) (any, error) {
	if js == readStorageJS {
		return v.answer, nil
	}
	return v.fakeView.Eval(context.Background(), js)
}

func TestAPhonesPageStorageGoesBackToTheCardOncePerChange(t *testing.T) {
	set := newNativeSet(t.Context(), func() nativeHost { return nil })
	mac := &storageSaver{chrome: &chrome{}}
	p := &nativePage{card: "tg", synced: map[string]string{}}
	p.setCookies(mac)
	view := &storageView{fakeView: &fakeView{}, answer: `{"origin":"https://web.telegram.org","items":[["user_auth","{\"dcID\":2}"]]}`}
	set.push(p, view)
	set.push(p, view) // unchanged: not sent again
	if mac.count() != 1 {
		t.Fatalf("sent %d times, want once", mac.count())
	}
	if got := mac.saved[0]; got.Origin != "https://web.telegram.org" || len(got.Items) != 1 || got.Items[0][0] != "user_auth" {
		t.Fatalf("sent %+v", got)
	}
	view.answer = `{"origin":"https://web.telegram.org","items":[["user_auth","{\"dcID\":4}"]]}`
	set.push(p, view)
	if mac.count() != 2 {
		t.Fatal("a changed storage was not sent")
	}
	// Nothing to send: an empty storage, an opaque origin, a page that answered nothing, a gone view.
	for _, answer := range []any{`{"origin":"https://a.io","items":[]}`, `{"origin":"null","items":[["k","v"]]}`, "", nil, "evaluated"} {
		view.answer = answer
		set.push(p, view)
	}
	view.answer = `{"origin":"https://a.io","items":[["k","v"]]}`
	view.fakeView.gone = true
	set.push(p, view)
	if mac.count() != 2 {
		t.Fatalf("sent %d times for nothing", mac.count())
	}
}

// A Mac that cannot take storage (the desktop's own daemon) is never asked.
func TestNoStorageBackWhereTheMacTakesNone(t *testing.T) {
	set := newNativeSet(t.Context(), func() nativeHost { return nil })
	p := &nativePage{card: "c", synced: map[string]string{}}
	p.setCookies(&chrome{})
	view := &storageView{fakeView: &fakeView{}, answer: `{"origin":"https://a.io","items":[["k","v"]]}`}
	set.push(p, view) // must not panic, nothing to call
}

// The script in a page's shape: the page's own origin and string items, as pageStorageOf reads them.
func TestReadStorageJSAnswersItsOrigin(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	page := `
const m = new Map([['user_auth', '{"dcID":2}'], ['k', '</script> ']])
globalThis.location = { origin: 'https://web.telegram.org' }
globalThis.localStorage = Object.fromEntries(m)
console.log(eval(SCRIPT))
`
	out, err := exec.Command(node, "-e", "const SCRIPT = "+jsString(readStorageJS)+";"+page).CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v %s", err, out)
	}
	st := pageStorageOf(strings.TrimSpace(string(out)))
	if st == nil || st.Origin != "https://web.telegram.org" || len(st.Items) != 2 || st.Items[1] != [2]string{"k", "</script> "} {
		t.Fatalf("read %q → %+v", out, st)
	}
	// A view that decodes the answer to an object is read the same.
	if st := pageStorageOf(map[string]any{"origin": "https://a.io", "items": []any{[]any{"a", "b"}}}); st == nil || st.Items[0] != [2]string{"a", "b"} {
		t.Fatalf("object answer → %+v", st)
	}
}
