package source

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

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
		part, err := remote.PullFile(context.Background(), id, hash, from)
		if err != nil {
			return "", false, err
		}
		defer part.Body.Close()
		b, _ := io.ReadAll(part.Body)
		return string(b), part.Resumed, nil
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

// A room's member asks for a file a piece at a time, so no more than one piece waits on the way;
// a registry that carries no range answers the whole of it, and that is taken as it is.
func TestARoomsFileIsAskedForInPieces(t *testing.T) {
	const hash = "aa11"
	file := bytes.Repeat([]byte("0123456789abcdef"), (2*roomPiece+100)/16)
	ranges := true
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.Header.Get("Range")+" "+r.Header.Get("If-Range"))
		if !ranges {
			_, _ = w.Write(file)
			return
		}
		if r.URL.Path == "/api/room/artifacts/empty/file" {
			w.Header().Set("Content-Range", "bytes */0")
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		w.Header().Set("ETag", `"`+hash+`"`)
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(file))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	remote := &Remote{API: client, RoomLoose: true}
	ask := func(id string, from int64) (FilePart, []byte) {
		t.Helper()
		part, err := remote.PullFile(context.Background(), id, hash, from)
		if err != nil {
			t.Fatal(err)
		}
		defer part.Body.Close()
		b, err := io.ReadAll(part.Body)
		if err != nil {
			t.Fatal(err)
		}
		return part, b
	}
	var got []byte
	for more := true; more; {
		part, b := ask("c1", int64(len(got)))
		if !part.Resumed || len(b) > roomPiece {
			t.Fatalf("a piece of %d bytes, resumed %v", len(b), part.Resumed)
		}
		got, more = append(got, b...), part.More
	}
	if !bytes.Equal(got, file) {
		t.Fatalf("%d bytes, want %d", len(got), len(file))
	}
	// The first names no bytes yet; each one after it goes on only with the same ones.
	at := func(n int) string {
		return "bytes=" + strconv.Itoa(n*roomPiece) + "-" + strconv.Itoa((n+1)*roomPiece-1)
	}
	if want := []string{at(0) + " ", at(1) + ` "aa11"`, at(2) + ` "aa11"`}; strings.Join(asked, "\n") != strings.Join(want, "\n") {
		t.Fatalf("asked %q, want %q", asked, want)
	}
	if part, b := ask("empty", 0); part.More || len(b) != 0 {
		t.Fatalf("an empty file = %d bytes, more %v", len(b), part.More)
	}
	ranges = false
	if part, b := ask("c1", 5); part.Resumed || part.More || !bytes.Equal(b, file) {
		t.Fatalf("a whole answer = %d bytes, resumed %v more %v", len(b), part.Resumed, part.More)
	}
}
