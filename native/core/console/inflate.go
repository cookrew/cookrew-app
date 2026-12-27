package console

import (
	"compress/gzip"
	"errors"
	"io"
	"net/http"
	"strings"
)

// A SEALED ANSWER COMES COMPRESSED (http-compress.ts · sendBody, the machine's
// half). net/http offers gzip and inflates by itself, inside http.Transport,
// which a sealed request never passes: every answer inside the seal crossed as
// long as it is. The rule here is the Transport's own: offered only when the
// caller named no encoding, and then the caller reads a plain body and never
// hears of it. What is worth compressing is the machine's to say, by type and
// size: a picture, a file or a short answer comes as before.
//
// What the relay learns: an answer's compressed size where it saw its plain
// size. Each body is compressed alone, before it is sealed as it always was.

// inflatedMax is the most one answer may inflate to. The callers read at most
// 32 MB of a body (core/api · Raw); past this it is no answer but a bomb.
const inflatedMax = 64 << 20

var errInflatedTooLong = errors.New("the machine's answer is too long")

// offersGzip says whether a request may have its answer compressed. An event
// stream is left as it is: compressing one is a change of its own.
func offersGzip(req *http.Request) bool {
	return req.Method != http.MethodHead && req.Header.Get("Accept-Encoding") == "" && req.Header.Get("Range") == "" &&
		!strings.Contains(req.Header.Get("Accept"), "text/event-stream")
}

// inflated is the answer to a request that offered gzip, plain again.
func inflated(res *http.Response) *http.Response {
	if !strings.EqualFold(res.Header.Get("Content-Encoding"), "gzip") {
		return res
	}
	res.Header.Del("Content-Encoding")
	res.Header.Del("Content-Length")
	res.ContentLength, res.Uncompressed = -1, true
	res.Body = &inflatedBody{sealed: res.Body, left: inflatedMax}
	return res
}

// inflatedBody inflates a sealed body as it is read, a piece at a time.
type inflatedBody struct {
	sealed io.ReadCloser
	plain  *gzip.Reader
	left   int64
	err    error
}

func (b *inflatedBody) Read(p []byte) (int, error) {
	if b.err != nil {
		return 0, b.err
	}
	if b.plain == nil {
		// Here and not when the answer's head came: this waits for the body's first bytes.
		if b.plain, b.err = gzip.NewReader(b.sealed); b.err != nil {
			if b.err == io.EOF {
				b.err = io.ErrUnexpectedEOF // no body at all is not an empty one
			}
			return 0, b.err
		}
	}
	n, err := b.plain.Read(p)
	if b.left -= int64(n); b.left < 0 {
		_ = b.sealed.Close()
		n, err = 0, errInflatedTooLong
	}
	b.err = err
	return n, err
}

func (b *inflatedBody) Close() error { return b.sealed.Close() }
