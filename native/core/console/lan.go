package console

import (
	"net/url"
	"regexp"
	"strings"
)

// A MACHINE'S OWN PAGE (the Mac's LAN server, mobile-server.ts): the same web
// build as the console, served by the machine itself, so its API is this
// page's own origin and the credential is the machine's pairing token. The
// server marks the page <meta name="cookrew-machine" content="self"> and names
// the workspace in <meta name="cookrew-slug">; the React renderer's remote mode
// (remote-api.ts, pairing-scope.ts) did the same with a boot script.

// LanTokenKey is where a machine's own page keeps its token: the key every
// phone paired over the LAN already has it under (pairing-scope.ts · ROOT_TOKEN_KEY).
const LanTokenKey = "cookrew-pairing-token"

// lanTokenShape is what the Mac mints (randomBytes(24) in base64url), with room
// for a change of width (pairing-scope.ts · PAIRING_TOKEN_SHAPE).
var lanTokenShape = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

// LanTokenIn is the pairing token a link hands the page: ?token= (the URL
// `cookrew mobile` and the QR print) or #pair= (a pasted link); "" when there
// is none or it is not a token's shape.
func LanTokenIn(search, hash string) string {
	if q, err := url.ParseQuery(strings.TrimPrefix(search, "?")); err == nil {
		if t := q.Get("token"); lanTokenShape.MatchString(t) {
			return t
		}
	}
	if f, err := url.ParseQuery(strings.TrimPrefix(hash, "#")); err == nil {
		if t := f.Get("pair"); lanTokenShape.MatchString(t) {
			return t
		}
	}
	return ""
}

// WithoutLanToken is the address with the credential taken off (token from the
// query, pair from the fragment), so it is not left in the bar, a screenshot or
// a reload. Everything else the address said is kept.
func WithoutLanToken(path, search, hash string) string {
	out := path
	if q, err := url.ParseQuery(strings.TrimPrefix(search, "?")); err == nil && search != "" {
		q.Del("token")
		if s := q.Encode(); s != "" {
			out += "?" + s
		}
	} else if search != "" {
		out += search
	}
	if f, err := url.ParseQuery(strings.TrimPrefix(hash, "#")); err == nil && hash != "" {
		f.Del("pair")
		if s := f.Encode(); s != "" {
			out += "#" + s
		}
	} else if hash != "" {
		out += hash
	}
	return out
}

var lanSlugShape = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// LanSlug is the workspace slug the server named, or "" when it is not one
// (the root page). Only the minted slug's characters pass: it becomes a path.
func LanSlug(raw string) string {
	if len(raw) > 64 || !lanSlugShape.MatchString(raw) {
		return ""
	}
	return raw
}
