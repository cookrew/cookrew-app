package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

// What the computer sent for an artifact, as this device reads it
// (artifact/artifact-decode.ts), and its shared folders (artifact/files-data.ts).

type artifactPayload struct {
	Kind     string `json:"kind"` // note | link | unavailable | file
	Name     string `json:"name"`
	Title    string `json:"title,omitempty"`
	Markdown string `json:"markdown,omitempty"`
	URL      string `json:"url,omitempty"`
	Why      string `json:"why,omitempty"`
	Mime     string `json:"mime,omitempty"`
	Hash     string `json:"hash,omitempty"`
	Bytes    []byte `json:"-"`
}

const artifactNameHeader = "x-cookrew-artifact"

var strongHash = regexp.MustCompile(`^"([0-9a-f]{64})"$`)

func baseType(h http.Header) string {
	ct := "application/octet-stream"
	if v := h.Values("content-type"); len(v) > 0 {
		ct = v[0]
	}
	return strings.ToLower(jsTrim(strings.Split(ct, ";")[0]))
}

// header is Headers.get: nil when absent.
func header(h http.Header, name string) *string {
	if v := h.Values(name); len(v) > 0 {
		s := strings.Join(v, ", ")
		return &s
	}
	return nil
}

func isWebURL(raw string) bool {
	u, ok := parseWebURL(raw) // new URL(raw), url_whatwg.go
	return ok && (u.scheme == "https" || u.scheme == "http")
}

func envelopeOf(body []byte) *artifactPayload {
	var v map[string]any
	if json.Unmarshal(body, &v) != nil || v == nil {
		return nil
	}
	text := func(k string) (string, bool) { s, ok := v[k].(string); return s, ok }
	name, ok := text("name")
	if !ok {
		return nil
	}
	switch v["kind"] {
	case "note":
		title, ok1 := text("title")
		md, ok2 := text("markdown")
		if ok1 && ok2 {
			return &artifactPayload{Kind: "note", Name: name, Title: title, Markdown: md}
		}
	case "unavailable":
		if why, ok := text("why"); ok {
			return &artifactPayload{Kind: "unavailable", Name: name, Why: why}
		}
	case "link":
		if u, ok := text("url"); ok {
			if isWebURL(u) {
				return &artifactPayload{Kind: "link", Name: name, URL: u}
			}
			return &artifactPayload{Kind: "unavailable", Name: name, Why: "This card is not showing a web page this device can open."}
		}
	}
	return nil
}

// nameFrom: the route's percent-encoded name, else the card's, else "artifact".
func nameFrom(h *string, fallback string) string {
	if h != nil && *h != "" {
		if name, err := url.PathUnescape(*h); err == nil && utf8.ValidString(name) {
			if name = jsTrim(name); name != "" {
				return name
			}
		}
	}
	if f := jsTrim(fallback); f != "" {
		return f
	}
	return "artifact"
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func filePayload(h http.Header, body []byte, nameHeader, fallback string) artifactPayload {
	p := artifactPayload{Kind: "file", Name: nameFrom(header(h, nameHeader), fallback), Mime: baseType(h), Bytes: body}
	if m := strongHash.FindStringSubmatch(h.Get("etag")); m != nil {
		p.Hash = m[1]
	} else {
		p.Hash = sha256Hex(body)
	}
	return p
}

// decodeArtifact is decodeArtifactResponse: an envelope only when the route did not name a file.
func decodeArtifact(h http.Header, body []byte, fallback string) artifactPayload {
	saysFile := header(h, artifactNameHeader) != nil || strongHash.MatchString(h.Get("etag"))
	if baseType(h) == "application/json" && !saysFile {
		if env := envelopeOf(body); env != nil {
			return *env
		}
	}
	return filePayload(h, body, artifactNameHeader, fallback)
}

// showAs is showOf's kind: frame (a note, html, markdown), image, pdf, save-only, link, unavailable.
func showAs(p artifactPayload) string {
	switch p.Kind {
	case "note":
		return "frame"
	case "link", "unavailable":
		return p.Kind
	}
	switch {
	case p.Mime == "text/html" || p.Mime == "text/markdown":
		return "frame"
	case strings.HasPrefix(p.Mime, "image/"):
		return "image"
	case p.Mime == "application/pdf":
		return "pdf"
	}
	return "save-only"
}

// saveNameOf: a note saves as markdown.
func saveNameOf(p artifactPayload) string {
	if p.Kind == "note" && !regexp.MustCompile(`(?i)\.(md|markdown)$`).MatchString(p.Name) {
		return p.Name + ".md"
	}
	return p.Name
}

// ── files-data.ts ──

type fileRoot struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type fileEntry struct {
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	Size    float64 `json:"size"`
	MtimeMs float64 `json:"mtimeMs"`
	Mime    *string `json:"mime,omitempty"`
}

type filesListing struct {
	Path      string      `json:"path"`
	Entries   []fileEntry `json:"entries"`
	Truncated bool        `json:"truncated"`
}

type invalid string

func (e invalid) Error() string { return string(e) }

func finite(v any) bool {
	f, ok := v.(float64)
	return ok && !math.IsInf(f, 0) && !math.IsNaN(f)
}

func decodeFilesRoots(body []byte) ([]fileRoot, error) {
	var v struct {
		Roots []map[string]any `json:"roots"`
	}
	var probe map[string]json.RawMessage
	if json.Unmarshal(body, &probe) != nil || probe == nil || json.Unmarshal(body, &v) != nil || v.Roots == nil {
		return nil, invalid("Invalid shared folders")
	}
	roots := []fileRoot{}
	for _, r := range v.Roots {
		name, ok1 := r["name"].(string)
		path, ok2 := r["path"].(string)
		if !ok1 || !ok2 || !strings.HasPrefix(path, "/") {
			return nil, invalid("Invalid shared folders")
		}
		roots = append(roots, fileRoot{name, path})
	}
	return roots, nil
}

func decodeFilesListing(body []byte) (filesListing, error) {
	bad := invalid("Invalid folder listing")
	var v map[string]any
	if json.Unmarshal(body, &v) != nil || v == nil {
		return filesListing{}, bad
	}
	path, ok1 := v["path"].(string)
	entries, ok2 := v["entries"].([]any)
	truncated, ok3 := v["truncated"].(bool)
	if !ok1 || !ok2 || !ok3 {
		return filesListing{}, bad
	}
	out := filesListing{Path: path, Entries: []fileEntry{}, Truncated: truncated}
	for _, raw := range entries {
		e, ok := raw.(map[string]any)
		if !ok {
			return filesListing{}, bad
		}
		name, _ := e["name"].(string)
		kind, _ := e["kind"].(string)
		mime, hasMime := e["mime"]
		mimeStr, mimeOK := mime.(string)
		if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") ||
			(kind != "dir" && kind != "file" && kind != "other") || !finite(e["size"]) || !finite(e["mtimeMs"]) ||
			(hasMime && !mimeOK) {
			return filesListing{}, bad
		}
		fe := fileEntry{Name: name, Kind: kind, Size: e["size"].(float64), MtimeMs: e["mtimeMs"].(float64)}
		if hasMime {
			fe.Mime = &mimeStr
		}
		out.Entries = append(out.Entries, fe)
	}
	return out, nil
}

// ── open-files.ts ──

// filesLocation is FilesLocation: roots (Root nil), a folder, or a file (Name set).
type filesLocation struct {
	Kind    string    `json:"kind"`
	Root    *fileRoot `json:"root,omitempty"`
	Folders []string  `json:"folders"`
	Name    string    `json:"name,omitempty"`
}

// filesBack is filesSheet.back: nil closes the sheet.
func filesBack(at *filesLocation) *filesLocation {
	if at == nil || at.Kind == "roots" {
		return nil
	}
	if at.Kind == "file" {
		return &filesLocation{Kind: "folder", Root: at.Root, Folders: at.Folders}
	}
	if len(at.Folders) == 0 {
		return &filesLocation{Kind: "roots"}
	}
	return &filesLocation{Kind: "folder", Root: at.Root, Folders: at.Folders[:len(at.Folders)-1]}
}
