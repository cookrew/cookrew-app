package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// counted is an answer of size bytes, and how many of them its reader took.
type counted struct {
	io.Reader
	taken atomic.Int64
}

func (c *counted) Read(p []byte) (int, error) {
	n, err := c.Reader.Read(p)
	c.taken.Add(int64(n))
	return n, err
}
func (c *counted) Close() error { return nil }

type answers struct{ body *counted }

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: a.body, Request: r}, nil
}

func jsonString(bytes int64) *counted {
	return &counted{Reader: io.MultiReader(strings.NewReader(`"`), io.LimitReader(letters{}, bytes-2), strings.NewReader(`"`))}
}

type letters struct{}

func (letters) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'a'
	}
	return len(p), nil
}

// A machine's JSON answer is read up to a bound, which holds the longest there is, and past it the
// caller is told so in words. An answer nobody reads is not read to its end.
func TestAJSONAnswerIsReadUpToABound(t *testing.T) {
	reads := map[string]func(*Client, *string) error{
		"Do": func(c *Client, out *string) error {
			return c.Do(context.Background(), http.MethodPost, "/api/x", nil, out)
		},
		"GetTagged": func(c *Client, _ *string) error {
			_, err := c.GetTagged(context.Background(), "/api/x", "")
			return err
		},
	}
	for name, read := range reads {
		for _, one := range []struct {
			bytes int64
			long  bool
		}{{27 << 20, false}, {answerMax, false}, {answerMax + 1, true}, {48 << 20, true}} {
			body := jsonString(one.bytes)
			c := NewConsole(nil)
			c.Enter(Scope{Base: "http://machine.invalid"})
			c.HTTP = &http.Client{Transport: answers{body}}
			var out string
			err := read(c, &out)
			if one.long != (err != nil) || (err != nil && err.Error() != "the machine's answer is too long") {
				t.Errorf("%s of %d bytes: %v", name, one.bytes, err)
			}
			if taken := body.taken.Load(); taken > answerMax+1 {
				t.Errorf("%s of %d bytes took %d", name, one.bytes, taken)
			}
		}
	}
	body := jsonString(48 << 20)
	c := NewConsole(nil)
	c.Enter(Scope{Base: "http://machine.invalid"})
	c.HTTP = &http.Client{Transport: answers{body}}
	if err := c.Do(context.Background(), http.MethodPost, "/api/x", nil, nil); err != nil {
		t.Fatal(err)
	}
	if taken := body.taken.Load(); taken > 1<<20 {
		t.Errorf("an answer nobody reads: %d bytes taken", taken)
	}
}

// The bound does not get in the way of an ordinary answer over a real connection.
func TestAnAnswerNobodyReadsLeavesTheNextOneWhole(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer server.Close()
	c := NewConsole(nil)
	c.Enter(Scope{Base: server.URL})
	if err := c.Do(context.Background(), http.MethodPost, "/api/x", nil, nil); err != nil {
		t.Fatal(err)
	}
	var out struct{ OK bool }
	if err := c.Get(context.Background(), "/api/x", &out); err != nil || !out.OK {
		t.Fatalf("%+v, %v", out, err)
	}
}
