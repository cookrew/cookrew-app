package shell

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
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

// askOpen is the daemon's $shell:open.
func askOpen(b *Bridge, op, target string) error {
	_, err := b.Ask("$shell:open", []any{map[string]any{"op": op, "target": target}})
	return err
}

// files makes a folder holding each name, and returns it.
func files(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// fileLink is a file: link to path, as a browser card's URL has it (file:///C:/… on Windows).
func fileLink(path string) string {
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return (&url.URL{Scheme: "file", Path: p}).String()
}

// $shell:open: each op reaches the app's opener with what was checked; an unknown
// op, an app that cannot open, and the system's own refusal each come back.
func TestAskOpen(t *testing.T) {
	dir := files(t, "notes.txt", "report.pdf")
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	for _, ok := range [][2]string{
		{"external", "https://cookrew.dev/pair?code=中文"},
		{"path", filepath.Join(dir, "notes.txt")},
		{"reveal", filepath.Join(dir, "report.pdf")},
	} {
		if err := askOpen(b, ok[0], ok[1]); err != nil {
			t.Fatalf("%s %s: %v", ok[0], ok[1], err)
		}
	}
	for _, bad := range [][2]string{{"external", ""}, {"path", ""}, {"run", "https://cookrew.dev"}} {
		if err := askOpen(b, bad[0], bad[1]); err == nil {
			t.Fatalf("%s %q was opened", bad[0], bad[1])
		}
	}
	want := []string{"external https://cookrew.dev/pair?code=中文", "path " + filepath.Join(dir, "notes.txt"), "reveal " + filepath.Join(dir, "report.pdf")}
	if !reflect.DeepEqual(o.opened, want) {
		t.Fatalf("opened %q", o.opened)
	}
	o.openErr = errors.New("no application is associated with this file")
	if err := askOpen(b, "path", filepath.Join(dir, "notes.txt")); err == nil || !strings.Contains(err.Error(), "no application") {
		t.Fatalf("a failure: %v", err)
	}
	// An app that cannot open says so.
	if err := askOpen(&Bridge{Native: &fakeNative{}}, "external", "https://x.y"); err == nil {
		t.Fatal("an app with no opener answered")
	}
}

// openExternal opens what canonicalExternalUrl does (src/shared/external-url.ts),
// and mail links: http, https and mailto as written canonically, and a file: link
// to a document a browser shows, as that document's path (opened as a path: what
// was checked is what the system gets). Any other scheme, and a file: link to
// anything else, never reaches ShellExecute, which would run it.
func TestOpenExternalTakesLinksAndDocuments(t *testing.T) {
	dir := files(t, "report.html", "Board.HTM", "calc.exe")
	report, board, calc := filepath.Join(dir, "report.html"), filepath.Join(dir, "Board.HTM"), filepath.Join(dir, "calc.exe")
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	viaLocalhost := "FILE://localhost" + strings.TrimPrefix(fileLink(report), "file://")
	for link, want := range map[string]string{
		"HTTPS://EXAMPLE.COM/Docs?q=1#top":               "external https://EXAMPLE.COM/Docs?q=1#top",
		"http://127.0.0.1:41234/callback?code=x":         "external http://127.0.0.1:41234/callback?code=x",
		"mailto:someone@example.com?subject=Hello there": "external mailto:someone@example.com?subject=Hello%20there",
		// A quote would end the link's argument on the opener's command line.
		`https://example.com/?q=" --gpu-launcher=calc.exe`: "external https://example.com/?q=%22%20--gpu-launcher=calc.exe",
		fileLink(report): "path " + report,
		fileLink(board):  "path " + board,
		// The document's path is handed over, not the link: no query, no fragment.
		fileLink(report) + "?tab=2#results": "path " + report,
		viaLocalhost:                        "path " + report,
	} {
		o.opened = nil
		if err := askOpen(b, "external", link); err != nil {
			t.Errorf("%s: %v", link, err)
		} else if !reflect.DeepEqual(o.opened, []string{want}) {
			t.Errorf("%s: opened %q, want %q", link, o.opened, want)
		}
	}
	o.opened = nil
	for _, link := range []string{
		"file:///C:/Windows/System32/calc.exe",
		fileLink(calc),
		fileLink(calc) + "#.html", // the type is the path's, as canonicalExternalUrl reads it
		fileLink(calc) + "?.html",
		fileLink(report) + "%00.exe",
		fileLink(calc) + ".",              // Windows drops the dot: calc.exe
		fileLink(calc) + "%3Areport.html", // calc.exe's stream
		fileLink(filepath.Join(dir, "missing.html")),
		fileLink(dir),
		"file://evil.example/share/report.html",
		"ms-msdt:/id PCWDiagnostic /skip force",
		`search-ms:query=report&crumb=location:\\evil.example\share`,
		"ms-officecmd:%7B%22id%22:3%7D",
		"javascript:alert(1)",
		"vbscript:msgbox(1)",
		"ms-settings:privacy-webcam",
		"data:text/html,<script>alert(1)</script>",
		"about:blank",
		"https:example.com",
		"mailto:someone@example.com?subject=hi&Attach=%2Fetc%2Fpasswd",
		"mailto:someone@example.com?attachment=C%3A%5CUsers%5Cme%5C.ssh%5Cid_ed25519",
		`C:\Windows\System32\calc.exe`,
		"notepad.exe",
	} {
		if err := askOpen(b, "external", link); err == nil {
			t.Errorf("%q was opened", link)
		}
	}
	if len(o.opened) != 0 {
		t.Fatalf("opened %q", o.opened)
	}
	// calc.exe is refused for its type, wherever it is.
	if err := askOpen(b, "external", fileLink(calc)); err == nil || !strings.Contains(err.Error(), "a .exe file") {
		t.Fatalf("calc.exe: %v", err)
	}
}

// openPath opens a folder, or a document a browser shows. ShellExecute runs a
// program, a script, an installer or a shortcut it is handed: those are refused,
// with every other type nothing has asked for yet.
func TestOpenPathTakesFoldersAndDocuments(t *testing.T) {
	dir := files(t, "notes.txt", "Report.PDF", "setup.exe", "SETUP2.EXE", "run.bat", "run.cmd", "Cookrew.lnk", "setup.msi", "script.js", "tool.py", "letter.docx", "noext")
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	var want []string
	for _, p := range []string{dir, filepath.Join(dir, "notes.txt"), filepath.Join(dir, "Report.PDF")} {
		if err := askOpen(b, "path", p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
		want = append(want, "path "+p)
	}
	refused := []string{"notes.txt", `\\evil.example\share\notes.txt`, filepath.Join(dir, "setup.exe") + ".", filepath.Join(dir, "setup.exe") + "::$DATA"}
	for _, name := range []string{"setup.exe", "SETUP2.EXE", "run.bat", "run.cmd", "Cookrew.lnk", "setup.msi", "script.js", "tool.py", "letter.docx", "noext", "missing.txt"} {
		refused = append(refused, filepath.Join(dir, name))
	}
	if runtime.GOOS != "windows" { // a device, by a document's name
		if err := os.Symlink(os.DevNull, filepath.Join(dir, "null.txt")); err != nil {
			t.Fatal(err)
		}
		refused = append(refused, filepath.Join(dir, "null.txt"))
	}
	for _, p := range refused {
		if err := askOpen(b, "path", p); err == nil {
			t.Errorf("%q was opened", p)
		}
	}
	if !reflect.DeepEqual(o.opened, want) {
		t.Fatalf("opened %q", o.opened)
	}
}

// showItemInFolder shows whatever is there (Explorer selects it and runs nothing),
// but nothing that would end explorer's quoted /select argument, and no root.
func TestRevealShowsWhatIsThere(t *testing.T) {
	dir := files(t, "setup.exe", "notes.txt")
	o := &openerNative{fakeNative: &fakeNative{}}
	b := &Bridge{Native: o}
	for _, p := range []string{filepath.Join(dir, "setup.exe"), dir, filepath.Join(dir, "notes.txt") + string(filepath.Separator)} {
		if err := askOpen(b, "reveal", p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	for _, p := range []string{
		filepath.Join(dir, `notes.txt" "C:\Windows\System32\calc.exe`),
		"notes.txt",
		filepath.Join(dir, "missing.txt"),
		filepath.VolumeName(dir) + string(filepath.Separator),
	} {
		if err := askOpen(b, "reveal", p); err == nil {
			t.Errorf("%q was shown", p)
		}
	}
	want := []string{"reveal " + filepath.Join(dir, "setup.exe"), "reveal " + dir, "reveal " + filepath.Join(dir, "notes.txt")}
	if !reflect.DeepEqual(o.opened, want) {
		t.Fatalf("shown %q", o.opened)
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
