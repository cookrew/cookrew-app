package source

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// FilePulling streams a file artifact's bytes from the machine's artifact route
// (artifact-serve.ts): one request, the bytes as they are read from its disk.
type FilePulling interface {
	// PullFile answers the bytes of the file artifact id from byte from on.
	// resumed says the answer starts at from (the machine still holds the bytes
	// hash names); false is the whole file from its first byte.
	PullFile(ctx context.Context, id, hash string, from int64) (body io.ReadCloser, resumed bool, err error)
}

// ErrNotStreamed is a machine whose artifact route answers no stream of that
// file (an older build: a file past its cap comes back as words, not bytes).
var ErrNotStreamed = errors.New("that machine does not stream this file")

// artifactNameHeader is set on every answer that is a file's bytes.
const artifactNameHeader = "x-cookrew-artifact"

func (r *Remote) PullFile(ctx context.Context, id, hash string, from int64) (io.ReadCloser, bool, error) {
	r.mu.Lock()
	path := seated("/api/artifact/"+url.PathEscape(id)+"?stream=1", r.seat)
	// A room member reads an artifact's bytes through the room's door (src/main/room/room-artifacts.ts).
	// The relays pass back only type, encoding and ETag, so the room's answer carries neither the
	// artifact header nor a range: it is always the whole file, checked against the card's sha256.
	room := r.RoomLoose
	if room {
		path = "/api/room/artifacts/" + url.PathEscape(id) + "/file?stream=1"
	}
	r.mu.Unlock()
	header := http.Header{}
	if from > 0 && hash != "" && !room {
		header.Set("Range", "bytes="+strconv.FormatInt(from, 10)+"-")
		header.Set("If-Range", `"`+hash+`"`)
	}
	res, err := r.API.Pull(ctx, path, header)
	if err != nil {
		return nil, false, err
	}
	switch {
	case res.StatusCode/100 != 2:
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		res.Body.Close()
		return nil, false, &api.HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(msg))}
	case !room && res.Header.Get(artifactNameHeader) == "":
		res.Body.Close()
		return nil, false, ErrNotStreamed
	}
	return res.Body, res.StatusCode == http.StatusPartialContent, nil
}
