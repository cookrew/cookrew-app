package app

import (
	"regexp"
	"strings"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

// A BROWSER OR NOTE AS THE TROOP'S CARD DRAWS IT (pets/ItemPets.tsx ·
// itemFaceOf, zoom/zoom-model.ts · itemViewOf): what the item troop, its
// card and the bar's groups (zoom/BarGroups.tsx) read of a canvas card.

// itemFace is ItemPets.tsx · ItemFace with its ItemView.
type itemFace struct {
	ID, Kind, Title, Sub string
	Owners               []string
	Icon                 string // a browser's site icon, "" for none
	Body                 string // a note's opening lines
	// The ItemView: host, initial and line (its tint is tintOf(ID)).
	Host, Initial, Line string
}

const petNoteLines = 8

// itemFaceOf is a browser or note as the card draws it; ok false for anything else.
func itemFaceOf(n Card, owners []string) (itemFace, bool) {
	switch n.Kind {
	case "browser":
		tab := activeBrowserTab(n)
		title := jsTrim(tab.Title)
		if title == "" {
			title = n.Name
		}
		return itemFace{ID: n.ID, Kind: "browser", Title: title, Sub: petHostPath(tab.URL), Owners: owners, Icon: faviconOf(tab.URL),
			Host: itemHostOf(tab.URL), Initial: itemInitial(title), Line: tab.URL}, true
	case "note":
		lines := strings.Split(n.Content, "\n")
		return itemFace{ID: n.ID, Kind: "note", Title: n.Name, Sub: noteFirstLine(n.Content), Owners: owners,
			Body: strings.Join(lines[:min(len(lines), petNoteLines)], "\n"), Host: "note", Line: zoomFirstNoteLine(n.Content)}, true
	}
	return itemFace{}, false
}

var asciiAlnum = regexp.MustCompile(`[A-Za-z0-9]`)

// itemInitial is machine-view.ts · itemInitial: its first letter or digit, or a dot.
func itemInitial(title string) string {
	if m := asciiAlnum.FindString(title); m != "" {
		return strings.ToUpper(m)
	}
	return "·"
}

// itemHostOf is shared/item-look.ts · hostOf.
// opaqueHostOf is shared/item-look.ts · hostOf for a URL of a scheme of its
// own (screen://main, window://Simulator?id=103): new URL gives it an opaque
// host and a path, so it reads "main", "Simulator"; anything else is itself.
func opaqueHostOf(raw string) string {
	i := strings.Index(raw, "://")
	if i <= 0 {
		return raw
	}
	for _, r := range raw[:i] {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '+' || r == '-' || r == '.') {
			return raw
		}
	}
	rest := raw[i+3:]
	if q := strings.IndexAny(rest, "?#"); q >= 0 {
		rest = rest[:q]
	}
	host, path := rest, ""
	if j := strings.IndexByte(rest, '/'); j >= 0 {
		host, path = rest[:j], rest[j:]
	}
	if path == "/" || path == "" {
		return host
	}
	parts := strings.Split(path, "/")
	return host + strings.Join(parts[:min(2, len(parts))], "/")
}

func itemHostOf(raw string) string {
	u, ok := petURL(raw)
	if !ok {
		return opaqueHostOf(raw)
	}
	if u.scheme == "file" {
		parts := strings.Split(u.path, "/")
		dir := ""
		if len(parts) >= 2 {
			dir = parts[len(parts)-2]
		}
		return "file://" + dir
	}
	if u.path == "/" {
		return u.host()
	}
	parts := strings.Split(u.path, "/")
	return u.host() + strings.Join(parts[:min(2, len(parts))], "/")
}

// zoomFirstNoteLine is zoom-model.ts · firstNoteLine: its heading marks gone, nothing else.
func zoomFirstNoteLine(text string) string {
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimLeft(raw, "#")
		if len(line) < len(raw) {
			line = strings.TrimLeftFunc(line, petIsSpace)
		}
		if line = jsTrim(line); line != "" {
			return line
		}
	}
	return ""
}

var jsUpperCaser = cases.Upper(language.Und)

// jsUpper is String.prototype.toUpperCase (its full mappings: ß → SS).
func jsUpper(s string) string { return jsUpperCaser.String(s) }

// petNoteLetter is a note's face: its name's first character, upper case, or a dot.
func petNoteLetter(title string) string {
	t := jsTrim(title)
	if t == "" {
		return "·"
	}
	r := []rune(t)[0]
	if r > 0xFFFF {
		// charAt(0) is half of it: a lone surrogate, which reads as U+FFFD.
		return "\uFFFD"
	}
	if u := jsUpper(string(r)); u != "" {
		return u
	}
	return "·"
}

// petBrowserLetter is a browser's seal with no picture and no icon: its first letter or digit.
func petBrowserLetter(title string) string {
	t := strings.TrimLeftFunc(jsTrim(title), func(r rune) bool {
		return !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	})
	if t == "" {
		return "·"
	}
	return strings.ToUpper(t[:1])
}
