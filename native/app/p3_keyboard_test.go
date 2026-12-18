package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
)

// The keyboard's messages and the bar's echo are the renderer's own
// (useRemoteKeyboard.ts · keyMsgsForInput, typedAfter), asked of the real
// module on random input events: İ, CJK, emoji (two UTF-16 units: a text,
// not a key), a paste past the 4096 cut, and input types it does not know.
func TestP3KeyboardMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(3, 17))
	datas := []any{nil, "", "a", "İ", "中", "中文", "🎉", "é", "e\u0301", " ", "\n", "hello", "İstanbul 中文 🎉🧪", strings.Repeat("x🎉", 2100)}
	types := []string{"insertText", "insertFromPaste", "insertFromDrop", "insertReplacementText", "insertLineBreak", "insertParagraph",
		"deleteContentBackward", "deleteWordBackward", "deleteContentForward", "deleteWordForward", "insertCompositionText", "historyUndo", ""}
	texts := []string{"", "abc", "İ", strings.Repeat("中", 30), "🎉🧪x", strings.Repeat("a", 23)}
	var cases []map[string]any
	for i := 0; i < 3000; i++ {
		cases = append(cases, map[string]any{"inputType": types[r.IntN(len(types))], "data": datas[r.IntN(len(datas))], "text": texts[r.IntN(len(texts))]})
	}
	var in bytes.Buffer
	for _, c := range cases {
		b, _ := json.Marshal(c)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/p3-keyboard.mjs")
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("oracle: %v", err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	bad := 0
	for i := 0; sc.Scan(); i++ {
		var want any
		json.Unmarshal(sc.Bytes(), &want)
		c := cases[i]
		var data *string
		if d, ok := c["data"].(string); ok {
			data = &d
		}
		msgs := p3KeyMsgsForInput(c["inputType"].(string), data)
		if msgs == nil {
			msgs = []map[string]any{}
		}
		raw, _ := json.Marshal(map[string]any{"msgs": msgs, "typed": p3TypedAfter(c["text"].(string), c["inputType"].(string), data)})
		var got any
		json.Unmarshal(raw, &got)
		if !reflect.DeepEqual(got, want) {
			if bad++; bad <= 5 {
				g, _ := json.Marshal(got)
				w, _ := json.Marshal(want)
				t.Errorf("%v: got %.300s want %.300s", c["inputType"], g, w)
			}
		}
		if i == len(cases)-1 && bad == 0 {
			t.Logf("%d cases agree", len(cases))
		}
	}
}

// p3RecLine keeps what a view sends its page.
type p3RecLine struct {
	mu  sync.Mutex
	got []map[string]any
}

func (l *p3RecLine) Send(m map[string]any) { l.mu.Lock(); l.got = append(l.got, m); l.mu.Unlock() }
func (l *p3RecLine) Close()                {}
func (l *p3RecLine) take() []map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	var g []map[string]any
	for _, m := range l.got {
		if m["t"] != "viewport-offer" && m["t"] != "watch-fields" { // the cast's own size and field watch, not input
			g = append(g, m)
		}
	}
	l.got = nil
	return g
}

// On a touch screen the page's frame carries ⌨: it opens the hidden field
// and RemoteKeyBar, what is typed goes to the page as keys (a word as text,
// Backspace as a key), the bar echoes it, Paste sends this device's
// clipboard as a paste, and ⌄ hides it all. With a mouse there is no ⌨.
func TestP3PhoneKeyboardFlow(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	line := &p3RecLine{}
	v := p3BarCast(t, 1180, 700, true)
	v.device, v.line, v.hasRev, v.revision, v.frameRev, v.id = nil, line, true, 3, 3, "rr-browser"
	s.cast = v
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		ui.Box(c).Size(1180, 760).Children(func() {
			v.viewWith(c, k, "the page", 1180, 700, nil)
			s.useLayers(c, k, 1180, 760)
		})
	}
	tt := ui.NewTester(view, 1180, 760)
	tt.Frame()
	if _, ok := tt.Find("Show keyboard"); ok {
		t.Fatal("a mouse got the phone's keyboard button")
	}
	tt.SetPreferences(ui.Preferences{Pointer: ui.PointerCoarse})
	tt.Frame()
	tt.Frame()
	tt.Click("Show keyboard")
	tt.Frame()
	tt.Frame()
	if !v.kbd.open || !tt.HasText("Typing into the page") {
		t.Fatalf("keyboard not up: open %v, %q", v.kbd.open, tt.Texts())
	}
	if active, _ := tt.TextInputActive(); !active {
		t.Fatal("the hidden field did not take the focus (the device's keyboard would not rise)")
	}
	tt.Type("h")
	tt.Frame()
	tt.Frame()
	got := line.take()
	if len(got) != 1 || got[0]["t"] != "key" || got[0]["key"] != "h" || got[0]["text"] != "h" || got[0]["revision"] != 3 {
		t.Fatalf("one letter: %v", got)
	}
	if !tt.HasText("h") {
		t.Fatalf("the bar does not echo it: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyBackspace)
	tt.Frame()
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["key"] != "Backspace" {
		t.Fatalf("backspace: %v", got)
	}
	tt.SetClipboard("from the phone")
	tt.Click("Paste from this phone into the page")
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["t"] != "paste" || got[0]["text"] != "from the phone" {
		t.Fatalf("paste: %v", got)
	}
	tt.Click("Select all in the page’s field")
	tt.Frame()
	if got = line.take(); len(got) != 1 || got[0]["key"] != "a" || got[0]["mods"] != p3Ctrl || got[0]["text"] != nil {
		t.Fatalf("select all: %v", got)
	}
	tt.Click("Hide the keyboard")
	tt.Frame()
	tt.Frame()
	if v.kbd.open || tt.HasText("Typing into the page") {
		t.Fatal("the bar stayed")
	}
	if _, ok := tt.Find("Show keyboard"); !ok {
		t.Fatalf("⌨ gone: %q", tt.Texts())
	}
}
