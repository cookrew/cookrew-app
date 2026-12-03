package shell

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

// An app that opens and keeps awake (Windows' nShell does).
type openerNative struct {
	*fakeNative
	opened  []string
	openErr error
	awake   []string
}

func (o *openerNative) Open(op, target string) error {
	o.opened = append(o.opened, op+" "+target)
	return o.openErr
}

func (o *openerNative) KeepAwake(id int, display, on bool) {
	what, state := "system", "off"
	if display {
		what = "display"
	}
	if on {
		state = "on"
	}
	o.awake = append(o.awake, fmt.Sprintf("%d %s %s", id, what, state))
}

// $shell:open: the daemon's openExternal, openPath and showItemInFolder, on an app
// that can; a link is a link (never a path to run); a failure comes back as one.
func TestAskOpen(t *testing.T) {
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	ask := func(op, target string) error {
		_, err := b.Ask("$shell:open", []any{map[string]any{"op": op, "target": target}})
		return err
	}
	for _, ok := range [][2]string{
		{"external", "https://cookrew.dev/pair?code=中文"},
		{"external", "mailto:someone@example.com"},
		{"path", `C:\Users\me\Documents\notes.txt`},
		{"reveal", `C:\Users\me\Downloads\report.pdf`},
	} {
		if err := ask(ok[0], ok[1]); err != nil {
			t.Fatalf("%s %s: %v", ok[0], ok[1], err)
		}
	}
	for _, bad := range [][2]string{
		{"external", `C:\Windows\System32\calc.exe`}, // a path is not a link
		{"external", "notepad.exe"},
		{"external", ""},
		{"run", "https://cookrew.dev"},
	} {
		if err := ask(bad[0], bad[1]); err == nil {
			t.Fatalf("%s %q was opened", bad[0], bad[1])
		}
	}
	want := []string{"external https://cookrew.dev/pair?code=中文", "external mailto:someone@example.com", `path C:\Users\me\Documents\notes.txt`, `reveal C:\Users\me\Downloads\report.pdf`}
	if !reflect.DeepEqual(o.opened, want) {
		t.Fatalf("opened %q", o.opened)
	}
	o.openErr = errors.New("no application is associated with this file")
	if err := ask("path", `C:\x.unknown`); err == nil || !strings.Contains(err.Error(), "no application") {
		t.Fatalf("a failure: %v", err)
	}
	// An app that cannot open says so.
	if _, err := (&Bridge{Native: &fakeNative{}}).Ask("$shell:open", []any{map[string]any{"op": "external", "target": "https://x.y"}}); err == nil {
		t.Fatal("an app with no opener answered")
	}
}

// $shell:keep-awake: each id on and off, with the display or not; nonsense ids are
// dropped, and an app that cannot is left alone.
func TestKeepAwakeEvents(t *testing.T) {
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	for _, args := range []map[string]any{
		{"id": 1.0, "display": false, "on": true},
		{"id": 2.0, "display": true, "on": true},
		{"id": 1.0, "on": false},
		{"id": 0.0, "on": true},
		{"id": -3.0, "on": true},
		{"id": 1.5, "on": true},
		{"id": "4", "on": true},
		{"on": true},
	} {
		if !b.Event("$shell:keep-awake", []any{args}) {
			t.Fatal("the shell's event was not taken")
		}
	}
	if want := []string{"1 system on", "2 display on", "1 system off"}; !reflect.DeepEqual(o.awake, want) {
		t.Fatalf("awake %q", o.awake)
	}
	(&Bridge{Native: &fakeNative{}}).Event("$shell:keep-awake", []any{map[string]any{"id": 1.0, "on": true}})
}
