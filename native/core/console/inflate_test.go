package console

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
)

// gz is a whole gzip body, in base64 as the stand-in Mac takes one.
func gz(plain []byte) []byte {
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	_, _ = w.Write(plain)
	_ = w.Close()
	return b.Bytes()
}

// downCounter counts what comes down the sealed line, as the relay sends it.
type downCounter struct{ n atomic.Int64 }

func (c *downCounter) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := http.DefaultTransport.RoundTrip(req)
	if err == nil && strings.HasPrefix(req.Header.Get(RelayRouteHeader), "~seal/down") {
		res.Body = countedBody{res.Body, &c.n}
	}
	return res, err
}

type countedBody struct {
	io.ReadCloser
	n *atomic.Int64
}

func (b countedBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.n.Add(int64(n))
	return n, err
}

// sealedMac is a relay's client with a session sealed to the Mac's own terminus, whose answers
// go out through the machine's own sendBody (http-compress.ts).
func sealedMac(t *testing.T, bodies map[string]any) (*Relay, *downCounter) {
	t.Helper()
	code := bytes.Repeat([]byte{77}, 32)
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}, "bodies": bodies})
	reg := consoletest.NewRegistry(t)
	reg.Macs[macID] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))
	down := &downCounter{}
	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, Client: &http.Client{Transport: down}, RetryEvery: 100 * time.Millisecond}
	t.Cleanup(relay.Forget)
	return relay, down
}

func read(t *testing.T, r *Relay, path string, headers ...string) (*http.Response, []byte, error) {
	t.Helper()
	req, _ := http.NewRequestWithContext(CodeSealed(context.Background()), http.MethodGet, r.Base(macID)+path, nil)
	for i := 0; i < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := r.RoundTrip(req)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	return res, body, err
}

// turns is JSON as a conversation's is: words, with keys and ids that come again and again.
func turns(n int) string {
	var b strings.Builder
	for i := 0; b.Len() < n; i++ {
		fmt.Fprintf(&b, `{"id":"turn-%08x","role":"assistant","at":%d,"text":"Read file number %d, changed line %d and ran its test."},`, i*2654435761, 1766800000000+i*977, i, i*i%911)
	}
	return b.String()[:n]
}

func TestASealedAnswerComesCompressedAndReadsPlain(t *testing.T) {
	sizes := map[string]int{"/api/none": 0, "/api/tiny": 20, "/api/under": 1023, "/api/over": 1024, "/api/page": 60_000, "/api/long": 300_000}
	bodies := map[string]any{"/api/picture": map[string]any{"type": "image/png", "body": turns(16_000)}}
	for path, n := range sizes {
		bodies[path] = map[string]any{"type": "application/json", "body": turns(n)}
	}
	relay, down := sealedMac(t, bodies)
	read(t, relay, "/api/tiny") // the session opens

	for path, n := range sizes {
		before := down.n.Load()
		res, body, err := read(t, relay, path)
		if err != nil || string(body) != turns(n) {
			t.Errorf("%s: %d bytes read of %d: %v", path, len(body), n, err)
		}
		if res.Header.Get("Content-Encoding") != "" {
			t.Errorf("%s says it is %s", path, res.Header.Get("Content-Encoding"))
		}
		if said := res.Header.Get("Content-Length"); said != "" && said != fmt.Sprint(n) {
			t.Errorf("%s: %s bytes said, %d read", path, said, n)
		}
		crossed := down.n.Load() - before
		t.Logf("%s: %d bytes, %d on the line", path, n, crossed)
		// Under 16 KB the machine sends it plain: the pad that hides its length would cost what compressing saves (seal-pad.ts).
		if n >= 60_000 && crossed > int64(n)/2 {
			t.Errorf("%s: %d bytes crossed as %d", path, n, crossed)
		}
	}
	// What the machine does not compress comes as it is.
	if res, body, err := read(t, relay, "/api/picture"); err != nil || string(body) != turns(16_000) || res.Uncompressed || res.Header.Get("Content-Length") != "16000" {
		t.Errorf("a picture: %d bytes, %v, %v", len(body), res.Header, err)
	}

	// The tag names the plain body: held, it is a 304 with nothing to inflate, by header and in the address.
	res, _, _ := read(t, relay, "/api/page")
	tag := res.Header.Get("Etag")
	if tag == "" {
		t.Fatal("no tag")
	}
	for _, again := range [][]string{{"/api/page", "If-None-Match", tag}, {"/api/page?etag=" + strings.ReplaceAll(tag, `"`, "%22")}} {
		if res, body, err := read(t, relay, again[0], again[1:]...); res.StatusCode != http.StatusNotModified || len(body) != 0 || err != nil {
			t.Errorf("held: %d, %d bytes, %v", res.StatusCode, len(body), err)
		}
	}

	// A caller that names an encoding gets what it named, and undoes it itself.
	if res, body, _ := read(t, relay, "/api/page", "Accept-Encoding", "gzip"); res.Header.Get("Content-Encoding") != "gzip" || len(body) >= 40_000 {
		t.Errorf("asked for gzip: %q, %d bytes", res.Header.Get("Content-Encoding"), len(body))
	}
	if res, body, _ := read(t, relay, "/api/page", "Accept-Encoding", "identity"); res.Header.Get("Content-Encoding") != "" || len(body) != 60_000 {
		t.Errorf("asked for no encoding: %q, %d bytes", res.Header.Get("Content-Encoding"), len(body))
	}
}

func TestACompressedAnswerThatIsNotOneIsRefused(t *testing.T) {
	whole := gz([]byte(turns(50_000)))
	raw := func(b []byte) map[string]any {
		return map[string]any{"type": "application/json", "raw": base64.StdEncoding.EncodeToString(b)}
	}
	relay, _ := sealedMac(t, map[string]any{
		"/api/bomb": raw(gz(make([]byte, inflatedMax+1))), "/api/most": raw(gz(make([]byte, inflatedMax))),
		"/api/cut": raw(whole[:len(whole)/2]), "/api/empty": raw(nil), "/api/other": raw([]byte("not gzip at all")),
	})
	if _, body, err := read(t, relay, "/api/bomb"); !errors.Is(err, errInflatedTooLong) || len(body) > inflatedMax {
		t.Errorf("a body past the limit: %d bytes, %v", len(body), err)
	}
	if _, body, err := read(t, relay, "/api/most"); err != nil || len(body) != inflatedMax {
		t.Errorf("a body at the limit: %d bytes, %v", len(body), err)
	}
	for _, path := range []string{"/api/cut", "/api/empty", "/api/other"} {
		if _, _, err := read(t, relay, path); err == nil {
			t.Errorf("%s read as a whole answer", path)
		}
	}
	if !relay.SealedWith(macID) {
		t.Error("the session ended over one bad answer")
	}
}

// What has come is read while the rest is on its way.
func TestAnAnswerInflatesAsItComes(t *testing.T) {
	r, w := io.Pipe()
	res := inflated(&http.Response{Header: http.Header{"Content-Encoding": {"gzip"}, "Content-Length": {"99"}}, Body: r}, false)
	z := gzip.NewWriter(w)
	go func() {
		_, _ = z.Write([]byte("the first words"))
		_ = z.Flush() // and the body goes on
	}()
	got := make([]byte, 15)
	if _, err := io.ReadFull(res.Body, got); err != nil || string(got) != "the first words" {
		t.Fatalf("%q, %v", got, err)
	}
	if res.Header.Get("Content-Length") != "" || res.ContentLength != -1 {
		t.Error("the compressed length is said of the plain body")
	}
	_ = res.Body.Close()
}

func TestWhoIsOfferedCompression(t *testing.T) {
	for name, c := range map[string]struct {
		method  string
		headers map[string]string
		offers  bool
	}{
		"an ordinary read":      {"GET", nil, true},
		"a post":                {"POST", nil, true},
		"an event stream":       {"GET", map[string]string{"Accept": "text/event-stream"}, false},
		"a caller with its own": {"GET", map[string]string{"Accept-Encoding": "br"}, false},
		"a part of a file":      {"GET", map[string]string{"Range": "bytes=0-99"}, false},
		"a head, with no body":  {"HEAD", nil, false},
	} {
		req, _ := http.NewRequest(c.method, "http://machine.test/api/x", nil)
		for k, v := range c.headers {
			req.Header.Set(k, v)
		}
		if offersGzip(req) != c.offers {
			t.Errorf("%s: offered %v", name, !c.offers)
		}
	}
}

func TestOnlyTheLiveViewsStreamIsAskedForCompressed(t *testing.T) {
	for name, c := range map[string]struct {
		method, path string
		headers      map[string]string
		asked        bool
	}{
		"opened":                       {"GET", "/api/socket-bridge?path=x&v=2", nil, true},
		"picked up again":              {"GET", "/api/socket-bridge?resume=a&after=3", nil, true},
		"a caller with its own":        {"GET", "/api/socket-bridge?path=x", map[string]string{"Accept-Encoding": "identity"}, false},
		"what goes up":                 {"POST", "/api/socket-bridge/a", nil, false},
		"a stream of the same name on": {"GET", "/api/socket-bridge/a", nil, false},
		"the events":                   {"GET", "/api/events?path=/api/socket-bridge", nil, false},
		"the fleet":                    {"GET", "/api/fleet/stream?fleet=1", nil, false},
		"a terminal":                   {"GET", "/api/terminal/a/stream", nil, false},
	} {
		req, _ := http.NewRequest(c.method, "http://machine.test"+c.path, nil)
		req.Header.Set("Accept", "text/event-stream")
		for k, v := range c.headers {
			req.Header.Set(k, v)
		}
		if isBridgeStream(req, c.path) != c.asked {
			t.Errorf("%s: asked %v", name, !c.asked)
		}
		if offersGzip(req) {
			t.Errorf("%s: offered gzip as an ordinary answer is", name)
		}
	}
}
