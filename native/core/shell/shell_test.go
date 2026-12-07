package shell

import (
	"errors"
	"reflect"
	"sync"
	"testing"
)

type fakeNative struct {
	mu      sync.Mutex
	notes   []Note
	clicked map[string]func()
	failed  map[string]func(string)
	closed  []string
	tray    *Tray
	trays   int
	focused int
	asked2  []string // asks that reached the app
	ax      bool
	asked   []Message
	touch   string   // what the finger does: "" = no sensor, else TouchID's answer
	reasons []string // the reasons the sheet was drawn with
}

func (f *fakeNative) Notify(n Note, clicked func(), failed func(string)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notes = append(f.notes, n)
	if f.clicked == nil {
		f.clicked, f.failed = map[string]func(){}, map[string]func(string){}
	}
	f.clicked[n.ID], f.failed[n.ID] = clicked, failed
}
func (f *fakeNative) CloseNotification(id string) { f.closed = append(f.closed, id) }
func (f *fakeNative) SetTray(t *Tray)             { f.tray, f.trays = t, f.trays+1 }
func (f *fakeNative) Focus()                      { f.focused++ }
func (f *fakeNative) Displays() []Display {
	return []Display{{ID: "1", X: 0, Y: 0, W: 1512, H: 982, ScaleFactor: 2, Primary: true}, {ID: "2", X: 1512, Y: 0, W: 1920, H: 1080, ScaleFactor: 1}}
}
func (f *fakeNative) Frames(maxSide int) ([]Frame, error) {
	return []Frame{{DisplayID: "1", JPEG: []byte{0xff, 0xd8}, Width: float64(maxSide), Height: float64(maxSide)}}, nil
}
func (f *fakeNative) Rect(r Rect, maxSide int) ([]byte, error) { return []byte{0xff, 0xd9}, nil }
func (f *fakeNative) Window() ([]byte, error)                  { return []byte{0x89, 'P'}, nil }
func (f *fakeNative) Message(m Message) (int, error) {
	f.mu.Lock()
	f.asked = append(f.asked, m)
	f.mu.Unlock()
	return m.Default, nil
}
func (f *fakeNative) ScreenRecording() bool  { return true }
func (f *fakeNative) Accessibility() bool    { return f.ax }
func (f *fakeNative) AccessibilityAsk() bool { f.asked2 = append(f.asked2, "ax"); return f.ax }
func (f *fakeNative) TouchIDAvailable() bool { return f.touch != "" }
func (f *fakeNative) TouchID(reason string) string {
	f.mu.Lock()
	f.reasons = append(f.reasons, reason)
	f.mu.Unlock()
	if f.touch == "" {
		return "unavailable"
	}
	return f.touch
}
func (f *fakeNative) Identity() Identity {
	return Identity{Name: "Cookrew", Bundle: "dev.cookrew.app", Exe: "/Applications/Cookrew.app/Contents/MacOS/Cookrew", Packaged: true}
}
func (f *fakeNative) SecretsAvailable() bool { return true }
func (f *fakeNative) SecretsKey() (string, error) {
	return "a2V5", nil
}
func (f *fakeNative) Seal(plain string) (string, error) {
	// A stand-in with the shape of the app's: base64, refusing what is not it.
	return "sealed:" + plain, nil
}
func (f *fakeNative) Unseal(sealed string) (string, error) {
	if len(sealed) < 7 || sealed[:7] != "sealed:" {
		return "", errors.New("not sealed by Cookrew")
	}
	return sealed[7:], nil
}

type sent struct {
	channel string
	args    []any
}

func bridge() (*Bridge, *fakeNative, *[]sent) {
	n := &fakeNative{}
	var out []sent
	b := &Bridge{Native: n,
		Send: func(ch string, args ...any) error { out = append(out, sent{ch, args}); return nil },
		Window: func(target, name string, args ...any) error {
			out = append(out, sent{target + ":" + name, nil})
			return nil
		}}
	return b, n, &out
}

func TestEventsFromTheDaemon(t *testing.T) {
	b, n, out := bridge()
	if b.Event("workspace:state", nil) || b.Event("$shell", nil) {
		t.Fatal("not the shell's, taken")
	}
	b.Event("$shell:notify", []any{map[string]any{"id": "n1", "title": "Planner needs you", "body": "İstanbul 中文", "silent": true}})
	b.Event("$shell:notify", []any{map[string]any{"title": "no id"}})
	if len(n.notes) != 1 || n.notes[0] != (Note{"n1", "Planner needs you", "İstanbul 中文", true}) {
		t.Fatalf("notes %+v", n.notes)
	}
	n.clicked["n1"]()
	n.failed["n1"]("not allowed")
	want := []sent{{"$shell:notification", []any{"n1", "click"}}, {"$shell:notification", []any{"n1", "failed", "not allowed"}}}
	if !reflect.DeepEqual(*out, want) {
		t.Fatalf("sent %+v", *out)
	}
	*out = nil
	b.Event("$shell:tray", []any{map[string]any{"title": "● Remote", "tooltip": "Ada is on this Mac", "items": []any{
		map[string]any{"label": "Ada is on this Mac", "separator": false, "enabled": false},
		map[string]any{"label": "", "separator": true, "enabled": false},
		map[string]any{"label": "Stop", "separator": false, "enabled": true}}}})
	if n.tray == nil || n.tray.Title != "● Remote" || len(n.tray.Rows) != 3 || !n.tray.Rows[1].Separator || !n.tray.Rows[2].Enabled {
		t.Fatalf("tray %+v", n.tray)
	}
	n.tray.Choose(2)
	if !reflect.DeepEqual(*out, []sent{{"$shell:tray-click", []any{2}}}) {
		t.Fatalf("sent %+v", *out)
	}
	b.Event("$shell:tray", []any{nil})
	if n.tray != nil || n.trays != 2 {
		t.Fatalf("tray kept %+v", n.tray)
	}
	b.Event("$shell:focus", nil)
	b.Event("$shell:notify-close", []any{"n1"})
	if n.focused != 1 || !reflect.DeepEqual(n.closed, []string{"n1"}) {
		t.Fatalf("focus %d closed %v", n.focused, n.closed)
	}
	if b.Relaunching() {
		t.Fatal("relaunching before asked")
	}
	b.Event("$shell:relaunch", nil)
	if !b.Relaunching() {
		t.Fatal("relaunch not kept")
	}
}

func TestWordsToTheDaemon(t *testing.T) {
	b, _, out := bridge()
	b.OpenURL("cookrew://join/abc")
	b.SecondInstance([]string{"/Applications/Cookrew.app/Contents/MacOS/Cookrew", "cookrew://x"})
	b.Power("resume")
	b.Focused(false)
	b.Focused(true)
	want := []sent{
		{"$shell:open-url", []any{"cookrew://join/abc"}},
		{"$shell:second-instance", []any{[]any{"/Applications/Cookrew.app/Contents/MacOS/Cookrew", "cookrew://x"}}},
		{"$shell:power", []any{"resume"}},
		{"window:blur", nil},
		{"window:focus", nil},
	}
	if !reflect.DeepEqual(*out, want) {
		t.Fatalf("sent %+v", *out)
	}
}

// The daemon's asks for the screens (electron-shim.ts · screen, desktopCapturer):
// the displays as it maps a cast to them, each display's frames, an area, the window.
func TestAsks(t *testing.T) {
	b, _, _ := bridge()
	out, err := b.Ask("$shell:screen", []any{map[string]any{"op": "displays"}})
	if err != nil {
		t.Fatal(err)
	}
	m := out.(map[string]any)
	if m["primary"] != "1" || len(m["displays"].([]any)) != 2 {
		t.Fatalf("displays %+v", m)
	}
	if d := m["displays"].([]any)[1].(map[string]any); d["id"] != "2" || d["width"] != 1920.0 || d["scaleFactor"] != 1.0 {
		t.Fatalf("second display %+v", d)
	}

	out, err = b.Ask("$shell:screen", []any{map[string]any{"op": "frames", "maxSide": 960.0}})
	if err != nil {
		t.Fatal(err)
	}
	frames := out.(map[string]any)["frames"].([]any)
	if len(frames) != 1 || frames[0].(map[string]any)["displayId"] != "1" || len(frames[0].(map[string]any)["jpeg"].([]byte)) != 2 {
		t.Fatalf("frames %+v", frames)
	}

	out, _ = b.Ask("$shell:screen", []any{map[string]any{"op": "rect", "rect": map[string]any{"x": 10.0, "y": 20.0, "width": 30.0, "height": 40.0}}})
	if len(out.(map[string]any)["jpeg"].([]byte)) != 2 {
		t.Fatalf("rect %+v", out)
	}

	out, err = b.Ask("$shell:capture", []any{map[string]any{"op": "window"}})
	if err != nil || len(out.(map[string]any)["png"].([]byte)) != 2 {
		t.Fatalf("window %+v %v", out, err)
	}
	if _, err := b.Ask("$shell:screen", []any{map[string]any{"op": "shoot"}}); err == nil {
		t.Fatal("an unknown op was answered")
	}
	if _, err := b.Ask("$shell:nothing", nil); err == nil {
		t.Fatal("an unknown channel was answered")
	}
}

// A question is put to the person, and their button comes back; the screen
// grant is the app's own answer.
func TestAskDialogAndGrant(t *testing.T) {
	b, n, _ := bridge()
	out, err := b.Ask("$shell:dialog", []any{map[string]any{
		"op": "message", "type": "question", "title": "Restart Cookrew?", "text": "Agents keep running.",
		"detail": "Asks in flight are cut off.", "buttons": []any{"Restart Cookrew", "Later"}, "defaultId": 0.0, "cancelId": 1.0,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if out.(map[string]any)["response"] != 0 {
		t.Fatalf("answer %+v", out)
	}
	if len(n.asked) != 1 || !n.asked[0].Question || n.asked[0].Title != "Restart Cookrew?" || n.asked[0].Text != "Agents keep running." ||
		len(n.asked[0].Buttons) != 2 || n.asked[0].Buttons[1] != "Later" || n.asked[0].Cancel != 1 {
		t.Fatalf("asked %+v", n.asked)
	}

	out, err = b.Ask("$shell:grant", []any{map[string]any{"name": "screen"}})
	if err != nil || out.(map[string]any)["status"] != "granted" {
		t.Fatalf("grant %+v %v", out, err)
	}
	if _, err := b.Ask("$shell:grant", []any{map[string]any{"name": "camera"}}); err == nil {
		t.Fatal("a grant nothing answers was answered")
	}
	if _, err := b.Ask("$shell:dialog", []any{map[string]any{"op": "save"}}); err == nil {
		t.Fatal("a dialog op nothing answers was answered")
	}
}

// Sealing crosses as base64 of what the app sealed, and opening it again gives
// the value; anything else is refused with the app's words.
func TestAskSeal(t *testing.T) {
	b, _, _ := bridge()
	out, err := b.Ask("$shell:seal", []any{map[string]any{"plain": "sk-live-中文"}})
	if err != nil {
		t.Fatal(err)
	}
	sealed := out.(map[string]any)["sealed"].(string)
	if sealed != "sealed:sk-live-中文" {
		t.Fatalf("sealed %q", sealed)
	}
	out, err = b.Ask("$shell:unseal", []any{map[string]any{"sealed": sealed}})
	if err != nil || out.(map[string]any)["plain"] != "sk-live-中文" {
		t.Fatalf("plain %+v %v", out, err)
	}
	if _, err := b.Ask("$shell:unseal", []any{map[string]any{"sealed": "AAAA"}}); err == nil || err.Error() != "not sealed by Cookrew" {
		t.Fatalf("a wrong value: %v", err)
	}
	out, err = b.Ask("$shell:secrets", []any{map[string]any{"op": "available"}})
	if err != nil || out.(map[string]any)["available"] != true {
		t.Fatalf("available %+v %v", out, err)
	}
	if _, err := b.Ask("$shell:secrets", []any{map[string]any{"op": "rotate"}}); err == nil {
		t.Fatal("an op nothing answers was answered")
	}
}

// The two grants are the app's answers, worded as Electron words them.
func TestAskGrants(t *testing.T) {
	b, n, _ := bridge()
	n.ax = true
	out, err := b.Ask("$shell:grant", []any{map[string]any{"name": "accessibility"}})
	if err != nil || out.(map[string]any)["status"] != "granted" {
		t.Fatalf("accessibility %+v %v", out, err)
	}
	n.ax = false
	out, _ = b.Ask("$shell:grant", []any{map[string]any{"name": "accessibility"}})
	if out.(map[string]any)["status"] != "denied" {
		t.Fatalf("accessibility off: %+v", out)
	}
	if _, err := b.Ask("$shell:grant", []any{map[string]any{"name": "microphone"}}); err == nil {
		t.Fatal("a grant nothing answers was answered")
	}
}

// Asking for Accessibility WITH the prompt is the call that lists the app in
// Settings (isTrustedAccessibilityClient(true)); without it, only the status.
func TestAskAccessibilityPrompt(t *testing.T) {
	b, n, _ := bridge()
	n.ax = true
	out, err := b.Ask("$shell:grant", []any{map[string]any{"name": "accessibility", "prompt": true}})
	if err != nil || out.(map[string]any)["status"] != "granted" {
		t.Fatalf("prompted %+v %v", out, err)
	}
	if len(n.asked2) != 1 {
		t.Fatalf("the app was not asked to prompt: %v", n.asked2)
	}
	// A plain status read must not raise anything.
	if _, err := b.Ask("$shell:grant", []any{map[string]any{"name": "accessibility"}}); err != nil {
		t.Fatal(err)
	}
	if len(n.asked2) != 1 {
		t.Fatalf("a status read raised the prompt: %v", n.asked2)
	}
}

// TOUCH ID IS THE APP'S TO ASK (B4): availability is a plain read that draws
// nothing; a prompt carries its reason to the system's sheet and answers what
// the finger did, a cancel apart from a wrong finger.
func TestAskTouchID(t *testing.T) {
	b, n, _ := bridge()
	out, err := b.Ask("$shell:touchid", []any{map[string]any{"op": "available"}})
	if err != nil || out.(map[string]any)["available"] != false {
		t.Fatalf("no sensor said available: %+v %v", out, err)
	}
	for _, finger := range []string{"approved", "refused", "cancelled"} {
		n.touch = finger
		out, err = b.Ask("$shell:touchid", []any{map[string]any{"op": "available"}})
		if err != nil || out.(map[string]any)["available"] != true {
			t.Fatalf("a sensor said unavailable: %+v %v", out, err)
		}
		out, err = b.Ask("$shell:touchid", []any{map[string]any{"op": "prompt", "reason": "unlock Cookrew"}})
		if err != nil || out.(map[string]any)["result"] != finger {
			t.Fatalf("%s: answered %+v %v", finger, out, err)
		}
	}
	if len(n.reasons) != 3 || n.reasons[0] != "unlock Cookrew" {
		t.Fatalf("the sheet's reasons: %q (an availability read must draw nothing)", n.reasons)
	}
	if _, err := b.Ask("$shell:touchid", []any{map[string]any{"op": "enrol"}}); err == nil {
		t.Fatal("an op nothing answers was answered")
	}
}

// Who the app is, as System Settings lists it (the bundle's file name).
func TestAskIdentity(t *testing.T) {
	b, _, _ := bridge()
	out, err := b.Ask("$shell:identity", nil)
	if err != nil {
		t.Fatal(err)
	}
	m := out.(map[string]any)
	if m["name"] != "Cookrew" || m["bundle"] != "dev.cookrew.app" || m["packaged"] != true || m["exe"] == "" {
		t.Fatalf("identity %+v", m)
	}
}

// clipNative is a Native with a clipboard (core/shell · Clipboard).
type clipNative struct {
	fakeNative
	text   string
	writes []string
	fail   error
}

func (c *clipNative) ClipboardText() (string, error) { return c.text, c.fail }
func (c *clipNative) SetClipboardText(text string) error {
	if c.fail != nil {
		return c.fail
	}
	c.writes = append(c.writes, text)
	c.text = text
	return nil
}

// The daemon's clipboard on Windows is the app's (W3): a read answers the
// text, Chinese whole; a write puts exactly its text there; an app without a
// clipboard, a write without text and an unknown op are refused, not guessed.
func TestAskClipboard(t *testing.T) {
	c := &clipNative{text: "剪贴板：你好 𠀀"}
	b := &Bridge{Native: c}
	got, err := b.Ask("$shell:clipboard", []any{map[string]any{"op": "read"}})
	if err != nil || !reflect.DeepEqual(got, map[string]any{"text": "剪贴板：你好 𠀀"}) {
		t.Fatalf("read: %v %v", got, err)
	}
	got, err = b.Ask("$shell:clipboard", []any{map[string]any{"op": "write", "text": "写入：世界\r\n"}})
	if err != nil || !reflect.DeepEqual(got, map[string]any{}) || !reflect.DeepEqual(c.writes, []string{"写入：世界\r\n"}) {
		t.Fatalf("write: %v %v %q", got, err, c.writes)
	}
	// An empty text is a text: Electron's writeText('') empties the clipboard.
	if _, err := b.Ask("$shell:clipboard", []any{map[string]any{"op": "write", "text": ""}}); err != nil || c.text != "" {
		t.Fatalf("write empty: %v %q", err, c.text)
	}
	for _, args := range [][]any{
		{map[string]any{"op": "write"}},
		{map[string]any{"op": "write", "text": 3.0}},
		{map[string]any{"op": "clear"}},
		{},
	} {
		if _, err := b.Ask("$shell:clipboard", args); err == nil {
			t.Errorf("%v: answered", args)
		}
	}
	if len(c.writes) != 2 {
		t.Fatalf("a refused ask wrote: %q", c.writes)
	}
	c.fail = errors.New("the clipboard is busy")
	if _, err := b.Ask("$shell:clipboard", []any{map[string]any{"op": "read"}}); err == nil {
		t.Fatal("a failed read answered")
	}
	if _, err := (&Bridge{Native: &fakeNative{}}).Ask("$shell:clipboard", []any{map[string]any{"op": "read"}}); err == nil {
		t.Fatal("an app without a clipboard answered")
	}
}
