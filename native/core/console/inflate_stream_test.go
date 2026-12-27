package console

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// One small event, and the stream stays open with no second one: compressed from a machine that knows the
// header, plain from one that does not, which has to be the older machine's whole answer.
func TestALiveViewsEventComesWithNothingBehindIt(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		t.Run(fmt.Sprint("legacy=", legacy), func(t *testing.T) {
			relay, _ := sealedMac(t, map[string]any{
				"/api/socket-bridge": map[string]any{"event": "first", "legacy": legacy},
			})
			ctx, cancel := context.WithTimeout(CodeSealed(context.Background()), 5*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, relay.Base(macID)+"/api/socket-bridge?resume=session", nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Accept", "text/event-stream")
			res, err := relay.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if got, want := res.Uncompressed, !legacy; got != want || res.Header.Get("Content-Encoding") != "" {
				t.Fatalf("uncompressed %v, want %v; encoding %q", got, want, res.Header.Get("Content-Encoding"))
			}
			r := bufio.NewReader(res.Body)
			var event strings.Builder
			for !strings.Contains(event.String(), "data: \"first\"\n\n") {
				line, err := r.ReadString('\n')
				if err != nil {
					t.Fatalf("single event did not flush: %q: %v", event.String(), err)
				}
				event.WriteString(line)
			}
			if !strings.Contains(event.String(), "event: ready\n") {
				t.Fatalf("unexpected event %q", event.String())
			}
		})
	}
}

func TestAStreamIsCountedByTheEvent(t *testing.T) {
	read := func(s string) (int64, error) {
		res := &http.Response{Header: http.Header{"Content-Encoding": {"gzip"}}, Body: io.NopCloser(strings.NewReader(string(gz([]byte(s)))))}
		body := inflated(res, true).Body
		defer body.Close()
		return io.Copy(io.Discard, body)
	}
	line := "data: " + strings.Repeat("a", 1<<20) + "\n"
	if long := strings.Repeat(line+"\n", 65); len(long) > inflatedMax {
		if n, err := read(long); n != int64(len(long)) || err != nil {
			t.Errorf("a long stream of small events: %d bytes of %d, %v", n, len(long), err)
		}
	} else {
		t.Fatal("the stream is not past an answer's limit")
	}
	for name, s := range map[string]string{
		"one line": strings.Repeat("a", inflatedEventMax+1), "many lines": strings.Repeat(line, 33),
	} {
		if _, err := read(s); !errors.Is(err, errInflatedTooLong) {
			t.Errorf("an event too long, %s: %v", name, err)
		}
	}
}
