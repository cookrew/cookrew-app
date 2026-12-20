package seal2

import (
	"bytes"
	"context"
	"errors"
	"io"
	"regexp"
	"sort"
	"strings"
)

// HTTPKind is the stream kind an HTTP exchange rides (http.ts · HTTP_KIND).
const HTTPKind = "http"

var (
	token   = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
	control = regexp.MustCompile("[\x00-\x1f\x7f]")
)

// IsLocalPath is a path on the far server, never a URL (http.ts · isLocalPath).
func IsLocalPath(p string) bool {
	return strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "//") && !strings.ContainsAny(p, "\\# ") && !control.MatchString(p)
}

// RequestFields is http.ts · requestFields: the headers lower-cased, then
// ":method" and ":path". Headers go in name order (a Go map has none).
func RequestFields(method, path string, headers map[string]string) (Fields, error) {
	if !token.MatchString(method) || !IsLocalPath(path) {
		return nil, errors.New("not a request this seal carries")
	}
	names := make([]string, 0, len(headers))
	lowered := map[string]string{}
	for name, value := range headers {
		l := strings.ToLower(name)
		if _, ok := lowered[l]; !ok {
			names = append(names, l)
		}
		lowered[l] = value
	}
	sort.Strings(names)
	out := Fields{}
	for _, n := range names {
		if n == ":method" || n == ":path" {
			continue
		}
		out = append(out, Field{n, lowered[n]})
	}
	return append(out, Field{":method", method}, Field{":path", path}), nil
}

// PlainHeaders is a head's fields as headers, or false for any that cannot be one.
func PlainHeaders(fields Fields, answer bool) (map[string]string, bool) {
	out := map[string]string{}
	for _, f := range fields {
		if strings.HasPrefix(f.Name, ":") {
			continue
		}
		checked := f.Value
		if answer && f.Name == "set-cookie" {
			checked = strings.ReplaceAll(checked, "\n", "")
		}
		if !token.MatchString(f.Name) || control.MatchString(checked) {
			return nil, false
		}
		out[f.Name] = f.Value
	}
	return out, true
}

// Response is a sealed HTTP answer. Body reads until the far end's END.
type Response struct {
	Status int
	Header map[string]string
	Body   *Stream
}

// Fetch sends one HTTP request as a stream of the session (http.ts · sealedFetch).
func (c *Conn) Fetch(ctx context.Context, method, path string, headers map[string]string, body []byte) (*Response, error) {
	if len(body) == 0 {
		return c.FetchFrom(ctx, method, path, headers, nil)
	}
	return c.FetchFrom(ctx, method, path, headers, bytes.NewReader(body))
}

// bodyPiece is how much of a request body is read at a time: one record's worth.
const bodyPiece = DataMax

// FetchFrom is Fetch with the body read as it is sent. The stream's credit paces
// the reads, so a file goes up whole and never stands in memory: a body cut at a
// fixed size would arrive as a shorter file with nothing to say so.
func (c *Conn) FetchFrom(ctx context.Context, method, path string, headers map[string]string, body io.Reader) (*Response, error) {
	fields, err := RequestFields(method, path, headers)
	if err != nil {
		return nil, err
	}
	s, err := c.OpenStream(HTTPKind, fields)
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { s.Abort(AbortCancel, "the caller stopped") })
	go func() {
		<-s.Done()
		stop()
	}()
	go func() {
		if body != nil {
			buf := make([]byte, bodyPiece)
			for {
				n, err := body.Read(buf)
				if n > 0 {
					if _, werr := s.Write(buf[:n]); werr != nil {
						// The far end answered (or refused) before the body ended: its answer stands.
						return
					}
				}
				if err == io.EOF {
					break
				}
				if err != nil {
					s.Abort(AbortCancel, "the request body failed")
					return
				}
			}
		}
		_ = s.CloseWrite()
	}()
	head, err := s.WaitHead(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	h, ok := PlainHeaders(head.Fields, true)
	if !ok {
		s.Abort(AbortProtocol, "an answer with unreadable headers")
		return nil, errors.New("the far end answered with headers that cannot be read")
	}
	return &Response{Status: head.Status, Header: h, Body: s}, nil
}
