package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
)

// FILE ARTIFACTS (src/main/file-artifacts.ts): a card that IS one file — an
// APK, a model, a dataset — kept in the machine's file store by its sha256.
// The desktop names a file on its own disk (artifact:file, no bytes over the
// link); a phone or the console sends the bytes (POST /api/artifacts/file),
// as an attachment goes up.

// FileArtifact is the card a kept file is.
type FileArtifact struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
	Hash string `json:"hash"`
	// Existed: the workspace had a card for these bytes under this name already.
	Existed bool `json:"existed"`
}

// FileArtifacts keeps a file of this device as a file artifact.
type FileArtifacts interface {
	// KeepFile makes a card of the file at path in a workspace ("" is the one in front).
	KeepFile(ctx context.Context, workspaceID, path string) (FileArtifact, error)
}

// MaxSentFile is the most a device sends as a file artifact over its line: what
// the machine takes of one upload on the sealed line (src/main/attachments.ts ·
// SEALED_ATTACH_MAX). A bigger file was sent for minutes and refused at the
// end; it is refused before a byte goes. Bigger files go by FTP.
const MaxSentFile = 32 << 20

// ErrFileTooBig is a file over MaxSentFile.
var ErrFileTooBig = errors.New("this file is too big to send from here; move it with FTP")

func (o *Owner) KeepFile(ctx context.Context, workspaceID, path string) (FileArtifact, error) {
	return ownerResult[FileArtifact](ctx, o, "artifact:file", path, workspaceID)
}

// KeepFile sends the file's bytes to the workspace the device is seated in.
func (r *Remote) KeepFile(ctx context.Context, _ string, path string) (FileArtifact, error) {
	var out FileArtifact
	info, err := os.Stat(path)
	if err != nil {
		return out, err
	}
	if info.Size() > MaxSentFile {
		return out, ErrFileTooBig
	}
	f, err := os.Open(path)
	if err != nil {
		return out, err
	}
	defer f.Close()
	name := filepath.Base(path)
	b, _, err := r.API.Raw(ctx, http.MethodPost, r.seatedPath("/api/artifacts/file?name="+url.QueryEscape(name)), "application/octet-stream", f)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(b, &out)
	return out, err
}

// FtpMachine is another machine of the account a file artifact can be sent to (a Mac, a sandbox).
type FtpMachine struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// FileSending sends a file artifact to another machine of the account, through
// the sealed FTP tunnel from the machine that holds it (src/main/ftp/ftp-door.ts).
type FileSending interface {
	FileMachines(ctx context.Context) ([]FtpMachine, error)
	// SendFile answers what the far machine kept.
	SendFile(ctx context.Context, cardID, machineID string) (string, error)
}

func (o *Owner) FileMachines(ctx context.Context) ([]FtpMachine, error) {
	return ownerResult[[]FtpMachine](ctx, o, "ftp:machines")
}

func (o *Owner) SendFile(ctx context.Context, cardID, machineID string) (string, error) {
	return ownerResult[string](ctx, o, "ftp:send", cardID, machineID)
}

func (r *Remote) FileMachines(ctx context.Context) ([]FtpMachine, error) {
	var out struct {
		Machines []FtpMachine `json:"machines"`
	}
	err := r.API.Do(ctx, http.MethodGet, r.seatedPath("/api/ftp/machines"), nil, &out)
	return out.Machines, err
}

func (r *Remote) SendFile(ctx context.Context, cardID, machineID string) (string, error) {
	var out struct {
		Said string `json:"said"`
	}
	err := r.API.Do(ctx, http.MethodPost, r.seatedPath("/api/ftp/send"), map[string]string{"card": cardID, "machine": machineID}, &out)
	return out.Said, err
}
