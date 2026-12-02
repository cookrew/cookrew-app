package shell

import (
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
