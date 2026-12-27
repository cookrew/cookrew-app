package console

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"math/rand"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// One event, and the stream stays open with no second one. The live view's comes compressed when the machine knows
// the app's word, which fails if the two sides come to say it differently; plain from a machine that knows only the
// first word, "1", and answers it with one window. The events and the fleet come plain through the real seal, also
// for a caller that names gzip itself: their lengths would tell of their words.
func TestAStreamsEventComesWithNothingBehindIt(t *testing.T) {
	const first = "event: ready\ndata: \"first\"\n\n"
	fleet := map[string]any{"type": "first"}
	long := strings.Repeat("a line of words ", 12_000)
	for _, c := range []struct {
		name, path, says, names string
		body                    map[string]any
		compressed              bool
	}{
		{"the live view", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "pictures": true}, true},
		{"the live view, words behind a picture", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "pictures": true, "picture": strings.Repeat("QUJD", 60_000)}, true},
		{"the live view, words longer than a block", "/api/socket-bridge?resume=session", "data: \"" + long + "\"\n\n", "", map[string]any{"event": long, "pictures": true}, true},
		{"the live view, an older machine", "/api/socket-bridge?resume=session", first, "", map[string]any{"event": "first", "legacy": true}, false},
		{"the live view, gzip named", "/api/socket-bridge?resume=session", first, "gzip", map[string]any{"event": "first", "pictures": true}, false},
		{"the events", "/api/events", first, "", map[string]any{"event": "first"}, false},
		{"the events, gzip named", "/api/events", first, "gzip", map[string]any{"event": "first"}, false},
		{"the fleet", "/api/fleet/stream", "data: {\"type\":\"first\"}\n\n", "", map[string]any{"fleet": fleet}, false},
		{"the fleet, gzip named", "/api/fleet/stream", "data: {\"type\":\"first\"}\n\n", "gzip", map[string]any{"fleet": fleet}, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			route, _, _ := strings.Cut(c.path, "?")
			relay, _ := sealedMac(t, map[string]any{route: c.body})
			ctx, cancel := context.WithTimeout(CodeSealed(context.Background()), 5*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, relay.Base(macID)+c.path, nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Accept", "text/event-stream")
			if c.names != "" {
				req.Header.Set("Accept-Encoding", c.names)
			}
			res, err := relay.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			// Cut well before the stream's next heartbeat, 10 s on. Either has the reader hand on what it held, so an
			// event is read in the end all the same: it counts only if it came before.
			var cut atomic.Bool
			late := time.AfterFunc(3*time.Second, func() { cut.Store(true); res.Body.Close() })
			defer late.Stop()
			if res.Uncompressed != c.compressed || res.Header.Get("Content-Encoding") != "" {
				t.Fatalf("uncompressed %v, want %v; encoding %q", res.Uncompressed, c.compressed, res.Header.Get("Content-Encoding"))
			}
			r := bufio.NewReader(res.Body)
			var event strings.Builder
			for !strings.Contains(event.String(), c.says) {
				line, err := r.ReadString('\n')
				if err != nil {
					t.Fatalf("a single event did not come: %q: %v", event.String(), err)
				}
				event.WriteString(line)
			}
			if cut.Load() {
				t.Fatal("the event was held until the stream ended")
			}
		})
	}
}

// letters is n letters of base64 with nothing in them that repeats, as a picture's are.
func letters(n int) string {
	b := make([]byte, n*3/4+3)
	rand.New(rand.NewSource(1)).Read(b)
	return base64.StdEncoding.EncodeToString(b)[:n]
}

func TestAStreamIsCountedByTheEvent(t *testing.T) {
	read := func(s string) (int64, error) {
		res := &http.Response{Header: http.Header{"Content-Encoding": {"gzip"}}, Body: io.NopCloser(strings.NewReader(string(gz([]byte(s)))))}
		body := inflated(res, true).Body
		defer body.Close()
		return io.Copy(io.Discard, body)
	}
	words := "data: " + strings.Repeat("a", 1<<19) + "\n\n"
	picture := "event: f\ndata: " + letters(16<<20) + "\n\n"
	for name, s := range map[string]string{
		"small events past an answer's limit together": strings.Repeat(words, 130),
		"the largest picture a socket brings":          picture,
		"words that repeat, after a picture":           picture + words,
	} {
		if n, err := read(s); n != int64(len(s)) || err != nil {
			t.Errorf("%s: %d bytes of %d, %v", name, n, len(s), err)
		}
	}
	if len(words)*130 <= inflatedMax {
		t.Fatal("the stream is not past an answer's limit")
	}
	line := "data: " + strings.Repeat("a", 1<<20) + "\n"
	for name, s := range map[string]string{
		"a picture":  "data: " + letters(inflatedEventMax+1),
		"many lines": strings.Repeat("data: "+letters(1<<20)+"\n", 18),
		// Under the bound, and a few KB on the line.
		"far more than it took on the line":           strings.Repeat("a", 4<<20),
		"the same in lines":                           strings.Repeat(line, 4),
		"the same, after a picture that paid in full": picture + strings.Repeat(line, 4),
	} {
		if _, err := read(s); !errors.Is(err, errInflatedTooLong) {
			t.Errorf("an event too long, %s: %v", name, err)
		}
	}
}
