package source

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A file is asked of the artifact route as a stream, from the byte a dropped
// fetch stopped at when the machine still holds the card's bytes.
func TestPullFileAsksForAStreamAndResumesByRange(t *testing.T) {
	const hash = "aa11"
	body := "0123456789"
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.RequestURI()+" "+r.Header.Get("Range")+" "+r.Header.Get("If-Range"))
		switch r.URL.Path {
		case "/api/artifact/old":
			_, _ = w.Write([]byte(`{"kind":"unavailable","name":"big.bin","why":"too large"}`))
		case "/api/artifact/gone":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"No such artifact."}`))
		default:
			w.Header().Set("x-cookrew-artifact", "a.bin")
			if r.Header.Get("Range") == "bytes=4-" && r.Header.Get("If-Range") == `"`+hash+`"` {
				w.Header().Set("Content-Range", "bytes 4-9/10")
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write([]byte(body[4:]))
				return
			}
			_, _ = w.Write([]byte(body))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client}
	var _ FilePulling = remote
	read := func(id string, from int64) (string, bool, error) {
		rc, resumed, err := remote.PullFile(context.Background(), id, hash, from)
		if err != nil {
			return "", false, err
		}
		defer rc.Close()
		b, _ := io.ReadAll(rc)
		return string(b), resumed, nil
	}

	if got, resumed, err := read("card/1", 0); err != nil || resumed || got != body {
		t.Fatalf("whole = %q resumed %v, %v", got, resumed, err)
	}
	if got, resumed, err := read("card/1", 4); err != nil || !resumed || got != body[4:] {
		t.Fatalf("from 4 = %q resumed %v, %v", got, resumed, err)
	}
	if len(asked) != 2 || !strings.HasPrefix(asked[0], "/api/artifact/card%2F1?stream=1 ") || asked[0] != "/api/artifact/card%2F1?stream=1  " {
		t.Fatalf("asked %q", asked)
	}
	if _, _, err := read("old", 0); !errors.Is(err, ErrNotStreamed) {
		t.Fatalf("an answer that is no file = %v, want ErrNotStreamed", err)
	}
	var refused *api.HTTPError
	if _, _, err := read("gone", 0); !errors.As(err, &refused) || refused.Status != http.StatusNotFound {
		t.Fatalf("a refusal = %v", err)
	}
}
