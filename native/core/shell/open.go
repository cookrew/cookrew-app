package shell

import (
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// THE DAEMON'S OPENER AND ITS STAY-AWAKE, WHERE IT HAS NEITHER (Windows).
// The Mac's daemon runs /usr/bin/open and caffeinate itself (electron-shim.ts);
// Windows has no such programs, so there the daemon asks the app, which has the
// system's own calls (ShellExecute, power requests) through MyGo.
//
// The app is the last gate before ShellExecute, which RUNS a program, a script, an
// installer or a shortcut it is handed, and starts whatever claims a scheme
// (ms-msdt:, search-ms: and ms-officecmd: have each been a way in). The daemon's
// callers check what they open, but that is not relied on: what may be opened is
// decided here, and what was checked is what is handed over.

// Opener opens what the daemon's shell.openExternal, openPath and
// showItemInFolder name, once open has checked it: "external" a web or mail link,
// as written canonically; "path" a folder or a document a browser shows (openPath's,
// or the document a file: link names: what was checked is what is handed over);
// "reveal" anything that is there, shown in its folder. A Native without it
// refuses $shell:open.
type Opener interface {
	Open(op, target string) error
}

// KeepAwaker holds the daemon's powerSaveBlocker: one system request per id,
// with the display too or not, until the daemon lets it go. It must not block:
// events arrive on the link's reading goroutine.
type KeepAwaker interface {
	KeepAwake(id int, display, on bool)
}

// open answers $shell:open {op: external | path | reveal, target}.
func (b *Bridge) open(arg any) (any, error) {
	m, _ := arg.(map[string]any)
	op, target := str(m["op"]), str(m["target"])
	o, ok := b.Native.(Opener)
	if !ok {
		return nil, errors.New("shell: this app opens nothing for the daemon")
	}
	var err error
	switch op {
	case "external":
		op, target, err = externalTarget(target)
	case "path":
		target, err = pathTarget(target)
	case "reveal":
		target, err = revealTarget(target)
	default:
		err = fmt.Errorf("shell: no open op %q", op)
	}
	if err == nil {
		err = o.Open(op, target)
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true}, nil
}

// documentTypes are the file types a browser shows: canonicalExternalUrl's
// RENDERABLE_FILE_TYPES (src/shared/external-url.ts), which open_types_test.go
// keeps this the same as. It is a list of what is safe to hand over, not of what
// is not: a type left off a list of programs is a program run.
var documentTypes = map[string]bool{
	"html": true, "htm": true, "xhtml": true,
	"pdf": true,
	"txt": true, "md": true, "log": true, "csv": true, "json": true, "xml": true, "yaml": true, "yml": true,
	"png": true, "jpg": true, "jpeg": true, "gif": true, "webp": true, "svg": true, "avif": true, "bmp": true, "ico": true,
}

// typeOf is a path's file type, lowercased, without its dot ("" for none).
func typeOf(path string) string {
	return strings.ToLower(strings.TrimPrefix(filepath.Ext(path), "."))
}

func aFileOfType(t string) string {
	if t == "" {
		return "a file with no type"
	}
	return "a ." + t + " file"
}

// externalTarget is what openExternal hands the system, by canonicalExternalUrl's
// rules, and mail links (the daemon's other callers send mailto:): an http, https
// or mailto link, as written canonically, opened as a link; or, for a file: link
// to a document a browser shows, that document's path, opened as one. Every other
// scheme is refused.
func externalTarget(raw string) (op, target string, err error) {
	u, err := url.Parse(raw)
	switch {
	case err != nil || u.Scheme == "":
		return "", "", errors.New("shell: not opened: openExternal takes a link, and this is none")
	case len(u.Scheme) == 1: // C:\…
		return "", "", errors.New("shell: not opened: openExternal takes a link, and this is a path")
	}
	switch u.Scheme { // url.Parse lowercases it: HTTPS:// is https
	case "http", "https":
		if u.Host == "" {
			return "", "", fmt.Errorf("shell: not opened: an %s link with no host", u.Scheme)
		}
		return "external", linkText(u), nil
	case "mailto":
		if mailAttaches(u) {
			return "", "", errors.New("shell: not opened: a mailto: link that asks to attach a file, which mail apps have taken from this computer")
		}
		return "external", linkText(u), nil
	case "file":
		path, err := fileLinkPath(u)
		if err != nil {
			return "", "", err
		}
		return "path", path, nil
	}
	return "", "", fmt.Errorf("shell: not opened: a %s: link. openExternal opens http, https and mailto links, and file: links to a document a browser shows; another scheme starts whatever program claims it", u.Scheme)
}

// mailAttaches says a mailto: link asks for an attachment (attach=, attachment=,
// in any case): mail apps have attached the local file such a link names to the
// mail they open. No link the daemon makes asks for one.
func mailAttaches(u *url.URL) bool {
	for key := range u.Query() {
		if strings.HasPrefix(strings.ToLower(key), "attach") {
			return true
		}
	}
	return false
}

// linkText is u written out, with what a URL never holds raw (a space, a quote,
// <>\^`{|}) percent-encoded, as a browser's href has it: on the opener's command
// line a quote would end the link's argument and begin another.
func linkText(u *url.URL) string {
	s := u.String()
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if c := s[i]; c <= ' ' || c == 0x7f || strings.IndexByte("\"<>\\^`{|}", c) >= 0 {
			fmt.Fprintf(&b, "%%%02X", c)
		} else {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// fileLinkPath is the document a file: link names on this computer, if a browser
// shows its type. The system is handed that path, which is what was checked, not
// the link: the link's query and fragment stay behind, as ShellExecute would make
// a path of them its own way.
func fileLinkPath(u *url.URL) (string, error) {
	p := u.Path
	switch {
	case u.User != nil || u.Opaque != "":
		return "", errors.New("shell: not opened: a file: link names a file as file:///C:/…, and this one does not")
	case len(u.Host) == 2 && u.Host[1] == ':' && isLetter(u.Host[0]):
		p = u.Host + p // file://C:/x, which a browser reads as file:///C:/x
	case u.Host != "" && !strings.EqualFold(u.Host, "localhost"):
		return "", errors.New("shell: not opened: a file: link opens a file on this computer, and this one names another")
	case len(p) >= 3 && p[0] == '/' && p[2] == ':' && isLetter(p[1]):
		p = p[1:] // file:///C:/x is C:/x
	}
	path, err := localPath(filepath.FromSlash(p))
	if err != nil {
		return "", err
	}
	if t := typeOf(path); !documentTypes[t] {
		return "", fmt.Errorf("shell: not opened: a file: link opens a document a browser shows (.html, .pdf, .txt, a picture), and this is %s", aFileOfType(t))
	}
	if fi, err := os.Stat(path); err != nil || !fi.Mode().IsRegular() {
		return "", errors.New("shell: not opened: the file: link's document is not there")
	}
	return path, nil
}

// pathTarget is what openPath opens: a folder, or a document a browser shows.
// ShellExecute RUNS a .exe, .bat, .cmd, .msi or .lnk it is handed, and any type a
// program claims to run (.js, .vbs, .py with Python's launcher…), so a file is
// opened only if its type is on documentTypes, as for file: links. Nothing calls
// openPath yet: one that needs another type adds it there, knowingly.
func pathTarget(raw string) (string, error) {
	path, err := localPath(raw)
	if err != nil {
		return "", err
	}
	fi, err := os.Stat(path)
	switch t := typeOf(path); {
	case err != nil:
		return "", errors.New("shell: not opened: nothing is there")
	case fi.IsDir():
	case !documentTypes[t]:
		return "", fmt.Errorf("shell: not opened: openPath opens a folder or a document a browser shows (.html, .pdf, .txt, a picture), and this is %s; Windows runs a program, a script or a shortcut it opens", aFileOfType(t))
	case !fi.Mode().IsRegular():
		return "", errors.New("shell: not opened: openPath opens a folder or a file, and this is neither (a device, a pipe)")
	}
	return path, nil
}

// revealTarget is what showItemInFolder shows: whatever is there, of any type, as
// Explorer selects it and runs nothing; but not a drive's root, which no folder
// holds. MyGo's call is explorer.exe /select,"<path>": localPath refuses the '"'
// that would end that argument early.
func revealTarget(raw string) (string, error) {
	path, err := localPath(raw)
	if err != nil {
		return "", err
	}
	if filepath.Dir(path) == path {
		return "", errors.New("shell: not opened: a drive's root is in no folder to show it in")
	}
	if _, err := os.Stat(path); err != nil {
		return "", errors.New("shell: not opened: nothing is there to show")
	}
	return path, nil
}

// localPath is p cleaned, if it names a place on this computer as Windows reads
// it. Refused: a relative path; another computer's or a device's (\\server\…,
// which is also how WebDAV is reached; \\?\…, \\.\…); a ':' past the drive's,
// which names an NTFS stream (calc.exe::$DATA is calc.exe); a name ending in '.'
// or ' ', which Windows drops (calc.exe. is calc.exe); and control characters and
// "*?<>|, which no name holds. The Mac never asks (its daemon runs /usr/bin/open),
// so Windows's rules hold everywhere.
func localPath(p string) (string, error) {
	refuse := func(what string) (string, error) { return "", errors.New("shell: not opened: " + what) }
	switch {
	case p == "":
		return refuse("no path")
	case strings.ContainsFunc(p, func(r rune) bool { return r < ' ' || r == 0x7f || strings.ContainsRune(`"*?<>|`, r) }):
		return refuse(`a path with a control character or one of "*?<>|, which no file's name has`)
	case len(p) >= 2 && isSep(p[0]) && isSep(p[1]):
		return refuse(`a path on another computer or a device (\\…)`)
	case !filepath.IsAbs(p):
		return refuse("a relative path")
	}
	rest := p
	if len(p) >= 2 && p[1] == ':' && isLetter(p[0]) {
		rest = p[2:]
	}
	if strings.Contains(rest, ":") {
		return refuse("a path with a ':' past the drive's, which names a file's stream")
	}
	clean := filepath.Clean(p)
	for _, name := range strings.FieldsFunc(clean, func(r rune) bool { return r < 0x80 && isSep(byte(r)) }) {
		if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
			return refuse("a name ending in a dot or a space, which Windows drops (calc.exe. is calc.exe)")
		}
	}
	return clean, nil
}

func isSep(c byte) bool { return c == '/' || c == '\\' }

func isLetter(c byte) bool { return 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' }

// keepAwake is the $shell:keep-awake event {id, display, on}.
func (b *Bridge) keepAwake(arg any) {
	m, _ := arg.(map[string]any)
	id, ok := m["id"].(float64)
	k, can := b.Native.(KeepAwaker)
	if !ok || !can || id < 1 || id != math.Trunc(id) || id > math.MaxInt32 {
		return
	}
	k.KeepAwake(int(id), m["display"] == true, m["on"] == true)
}
