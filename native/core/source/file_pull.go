package source

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// FilePulling streams a file artifact's bytes from the machine's artifact route
// (artifact-serve.ts), as they are read from its disk.
type FilePulling interface {
	// PullFile answers the bytes of the file artifact id from byte from on: all of
	// them, or the next piece of them.
	PullFile(ctx context.Context, id, hash string, from int64) (FilePart, error)
}

// FilePart is one answer of a file's bytes. The reader closes Body.
type FilePart struct {
	Body io.ReadCloser
	// Resumed: Body starts at the byte asked for (the machine still holds the bytes
	// the hash names). False: it is the whole file from its first byte.
	Resumed bool
	// More: the file goes on past this piece; ask again from its end.
	More bool
}

// roomPiece is how much of a file a room's member asks for at once. What a member has not
// read yet waits in the registry, whose line to the machine every member shares, so the next
// piece is asked for when the last is held.
const roomPiece = 16 << 20

// ErrNotStreamed is a machine whose artifact route answers no stream of that
// file (an older build: a file past its cap comes back as words, not bytes).
var ErrNotStreamed = errors.New("that machine does not stream this file")

// artifactNameHeader is set on every answer that is a file's bytes.
const artifactNameHeader = "x-cookrew-artifact"

func (r *Remote) PullFile(ctx context.Context, id, hash string, from int64) (FilePart, error) {
	r.mu.Lock()
	path := seated("/api/artifact/"+url.PathEscape(id)+"?stream=1", r.seat)
	// A room member reads an artifact's bytes through the room's door (src/main/room/room-artifacts.ts),
	// a piece at a time. The relays pass back no artifact header, so the bytes are checked against the
	// card's sha256; a registry that does not carry a range answers the whole file.
	room := r.RoomLoose
	if room {
		path = "/api/room/artifacts/" + url.PathEscape(id) + "/file?stream=1"
	}
	r.mu.Unlock()
	header := http.Header{}
	resume := from > 0 && hash != ""
	switch {
	case room && hash != "":
		header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, from+roomPiece-1))
	case resume:
		header.Set("Range", fmt.Sprintf("bytes=%d-", from))
	}
	// Not with a first piece: a page's browser asks a registry before it sends this one, and one
	// that carries no range would refuse it.
	if resume {
		header.Set("If-Range", `"`+hash+`"`)
	}
	res, err := r.API.Pull(ctx, path, header)
	if err != nil {
		return FilePart{}, err
	}
	switch {
	case res.StatusCode == http.StatusRequestedRangeNotSatisfiable && from == 0:
		// No first byte to answer: an empty file.
		res.Body.Close()
		return FilePart{Body: http.NoBody}, nil
	case res.StatusCode/100 != 2:
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		res.Body.Close()
		return FilePart{}, &api.HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(msg))}
	case !room && res.Header.Get(artifactNameHeader) == "":
		res.Body.Close()
		return FilePart{}, ErrNotStreamed
	}
	part := FilePart{Body: res.Body, Resumed: res.StatusCode == http.StatusPartialContent}
	if part.Resumed {
		start, end, total, ok := contentRange(res.Header.Get("Content-Range"))
		if ok && start != from {
			res.Body.Close()
			return FilePart{}, errOtherRange
		}
		part.More = ok && end+1 < total
	}
	return part, nil
}

// errOtherRange is an answer that starts at another byte than the one asked for.
var errOtherRange = errors.New("the machine answered another part of the file")

// contentRange reads "bytes 0-15/100".
func contentRange(said string) (start, end, total int64, ok bool) {
	n, err := fmt.Sscanf(said, "bytes %d-%d/%d", &start, &end, &total)
	return start, end, total, err == nil && n == 3
}
