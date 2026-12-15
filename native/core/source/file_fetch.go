package source

import (
	"context"
	"errors"
	"io"
	"path"

	"github.com/cookrew/cookrew-app/native/core/ftps"
)

// FileFetching fetches a file artifact's bytes from the machine's FTP door
// (src/main/ftp), sealed: what a phone opens a file of its Shelf with.
type FileFetching interface {
	// FetchFile writes the bytes of the file artifact name in a workspace to w.
	FetchFile(ctx context.Context, workspaceID, name string, w io.Writer) error
}

// ErrNoFTP is a source with no sealed line to the machine's FTP door.
var ErrNoFTP = errors.New("no sealed line to this machine's FTP door")

// FetchFile reads /<workspace>/<name> from the door (artifacts-volume.ts: a
// workspace's folder is its slug or its id).
func (r *Remote) FetchFile(ctx context.Context, workspaceID, name string, w io.Writer) error {
	if r.FTP == nil {
		return ErrNoFTP
	}
	token := ""
	if r.FTPToken != nil {
		token = r.FTPToken()
	}
	return ftps.Get(ctx, r.FTP, token, path.Join("/", workspaceID, path.Base(name)), w)
}
