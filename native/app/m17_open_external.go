package app

import (
	"net/url"
	"strconv"
	"strings"
)

// M17 · nodes/OpenExternal.tsx and shared/external-url.ts: hand a page to a
// REAL browser. What may be handed over is a web URL, plus a LOCAL FILE a
// browser can render (local reports are a normal product of working here).
// A page that cannot is a disabled button rather than no button, so the head
// does not reflow on the first navigation.

var m17RenderableFile = map[string]bool{
	"html": true, "htm": true, "xhtml": true, "pdf": true,
	"txt": true, "md": true, "log": true, "csv": true, "json": true, "xml": true, "yaml": true, "yml": true,
	"png": true, "jpg": true, "jpeg": true, "gif": true, "webp": true, "svg": true, "avif": true, "bmp": true, "ico": true,
}

// m17CanonicalExternalURL is external-url.ts · canonicalExternalUrl: the href
// to hand over, or "" when nothing may be.
func m17CanonicalExternalURL(raw string) string {
	if web, ok := parseWebURL(m17URLEncoded(raw)); ok && (strings.EqualFold(web.scheme, "http") || strings.EqualFold(web.scheme, "https")) {
		return web.href()
	}
	u, err := url.Parse(m17URLEncoded(raw))
	if err != nil {
		return ""
	}
	// A web URL parseWebURL refuses only for its userinfo (url_whatwg.go):
	// Go's own URL carries it, which is all this needs.
	if strings.EqualFold(u.Scheme, "http") || strings.EqualFold(u.Scheme, "https") {
		href := strings.ToLower(u.Scheme) + "://"
		if u.User != nil {
			href += u.User.String() + "@"
		}
		href += strings.ToLower(u.Hostname())
		if port := u.Port(); port != "" {
			href += ":" + port
		}
		href += u.EscapedPath()
		if href[len(href)-1] == '/' && u.Path == "" {
			// what `new URL` writes for an empty path
		}
		if u.RawQuery != "" || u.ForceQuery {
			href += "?" + u.RawQuery
		}
		if u.Fragment != "" {
			href += "#" + u.EscapedFragment()
		}
		return href
	}
	if !strings.EqualFold(u.Scheme, "file") {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(raw), "file:") {
		return ""
	}
	path := u.Path
	// A file of THIS computer: a host, or a path that begins with two separators, names a file on
	// another computer on Windows, and handing it over reaches out to that host
	// (external-url.ts · canonicalExternalUrl).
	if (u.Host != "" && !strings.EqualFold(u.Host, "localhost")) || namesAnotherComputer(path) {
		return ""
	}
	dot := strings.LastIndex(path, ".")
	slash := strings.LastIndex(path, "/")
	if dot < 0 || dot < slash || dot == len(path)-1 {
		return ""
	}
	ext, err := url.PathUnescape(path[dot+1:])
	if err != nil {
		return ""
	}
	if !m17RenderableFile[strings.ToLower(ext)] {
		return ""
	}
	// A file: href as the browser takes it: file:// + its path, its query and its fragment.
	href := "file://" + (&url.URL{Path: path}).EscapedPath()
	if u.RawQuery != "" || u.ForceQuery {
		href += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		href += "#" + u.EscapedFragment()
	}
	return href
}

// m17URLEncoded is what `new URL` does to the characters a URL may not carry
// literally: they are percent-encoded, not refused (parseWebURL takes a URL
// already written that way).
func m17URLEncoded(raw string) string {
	// `new URL` removes every ASCII tab or newline FIRST, anywhere in the
	// input, then drops C0 controls and spaces at either end — which is why
	// "ht\ntps://x" is a URL to it and not a scheme of its own.
	raw = strings.NewReplacer("\t", "", "\n", "", "\r", "").Replace(raw)
	raw = strings.TrimFunc(raw, func(r rune) bool { return r <= 0x20 })
	bad := func(c byte) bool {
		return c <= 0x20 || c == 0x7f || strings.IndexByte("\"<>`{}|^", c) >= 0
	}
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if bad(c) {
			s := strings.ToUpper(strconv.FormatInt(int64(c), 16))
			if len(s) < 2 {
				s = "0" + s
			}
			b.WriteString("%" + s)
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}
