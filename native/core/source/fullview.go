package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The deep end of an agent's full view (TerminalOverlay.tsx, stage/): the
// rail's index paged backwards (stream:index; /stream/index), a checkpoint
// translated by Sous (POST /api/translate), a prompt's
// pictures (/api/image), a new note or browser wired to its agent
// (POST /api/connections), and what an agent waits on — its
// subagents and its monitors (subagents:list, monitors:list and their
// events; /api/events' subagents and monitors).

// Each is optional: a source that cannot is asked by type assertion first.

// StreamIndexer pages a transcript's index (StreamIndexPage).
type StreamIndexer interface {
	StreamIndex(ctx context.Context, terminalID string, c Cursor) (json.RawMessage, error)
}

// Translator is Sous's translation: where it runs (null: this machine), and one piece.
type Translator interface {
	TranslateHost(ctx context.Context) (json.RawMessage, error)
	// Translate answers a TranslateResult: {ok,text,language} or {ok:false,failure}.
	Translate(ctx context.Context, text, language string) (json.RawMessage, error)
}

// ImageRef is where a picture's bytes are: a path, or an image block of a card's session file.
type ImageRef struct {
	Path       string `json:"path,omitempty"`
	TerminalID string `json:"terminalId,omitempty"`
	File       string `json:"file,omitempty"`
	UUID       string `json:"uuid,omitempty"`
	I          int    `json:"i"`
	// Side asks for the picture with its long side at most this (small-picture.ts); 0 for it whole.
	// A machine that has none so small, or does not know to, answers the whole picture.
	Side int `json:"side,omitempty"`
}

// Pictures reads a prompt's picture; nil bytes when there is none to draw.
type Pictures interface {
	ReadImage(ctx context.Context, ref ImageRef) (mime string, data []byte, err error)
}

// Wiring gives a card to an agent (POST /api/connections).
type Wiring interface {
	ConnectNodes(ctx context.Context, a, b string) error
}

// CrewSwap swaps two agents' places in a workspace's crew, on the machine
// (POST /api/workspaces/<id>/crew-swap; shared/crew-slots.ts): the arrangement
// every view lays the crew out by. Answers the workspace's swaps as they now stand.
type CrewSwap interface {
	SwapCrew(ctx context.Context, workspaceID, a, b string) (map[string]string, error)
}

// Watches is every card's subagents and live monitors, by terminal id.
type Watches interface {
	Subagents(ctx context.Context) (json.RawMessage, error)
	Monitors(ctx context.Context) (json.RawMessage, error)
}

const (
	// SubagentsChanged carries {terminalId, subagents} for one card, or {lists} for all.
	SubagentsChanged Kind = "subagents"
	// MonitorsChanged carries {terminalId, monitors} for one card, or {lists} for all.
	MonitorsChanged Kind = "monitors"
)

func (o *Owner) StreamIndex(ctx context.Context, id string, c Cursor) (json.RawMessage, error) {
	return o.invoke(ctx, "stream:index", id, c)
}

func (o *Owner) Subagents(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "subagents:list")
}

func (o *Owner) Monitors(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "monitors:list")
}

func (r *Remote) StreamIndex(ctx context.Context, id string, c Cursor) (json.RawMessage, error) {
	q := url.Values{}
	if c.After != "" {
		q.Set("after", c.After)
	}
	if c.Before != "" {
		q.Set("before", c.Before)
	}
	limit := c.Limit
	if limit <= 0 {
		limit = 100
	}
	q.Set("limit", strconv.Itoa(limit))
	return r.get(ctx, streamPath(id, "/index?"+q.Encode()))
}

func (r *Remote) TranslateHost(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/translate/host")
}

func (r *Remote) Translate(ctx context.Context, text, language string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPost, "/api/translate", map[string]string{"text": text, "language": language}, &out)
	return out, err
}

// ReadImage reads /api/image?path= or /api/terminal/:id/image?file=&uuid=&i= (remote-api.ts · readImage).
func (r *Remote) ReadImage(ctx context.Context, ref ImageRef) (string, []byte, error) {
	var path string
	if ref.Path != "" {
		path = "/api/image?path=" + url.QueryEscape(ref.Path)
	} else {
		path = "/api/terminal/" + url.PathEscape(ref.TerminalID) + "/image?file=" + url.QueryEscape(ref.File) +
			"&uuid=" + url.QueryEscape(ref.UUID) + "&i=" + strconv.Itoa(ref.I)
	}
	if ref.Side > 0 {
		path += "&side=" + strconv.Itoa(ref.Side)
	}
	data, err := r.API.Bytes(ctx, path)
	// No such picture is none to draw, not a failure.
	var gone *api.HTTPError
	if errors.As(err, &gone) && gone.Status == http.StatusNotFound {
		return "", nil, nil
	}
	if err != nil || len(data) == 0 {
		return "", nil, err
	}
	return http.DetectContentType(data), data, nil
}

func (r *Remote) ConnectNodes(ctx context.Context, a, b string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/connections", map[string]string{"a": a, "b": b}, nil)
}

func (r *Remote) SwapCrew(ctx context.Context, workspaceID, a, b string) (map[string]string, error) {
	var out struct {
		Slots map[string]string `json:"slots"`
	}
	err := r.API.Do(ctx, http.MethodPost, "/api/workspaces/"+url.PathEscape(workspaceID)+"/crew-swap", map[string]string{"a": a, "b": b}, &out)
	return out.Slots, err
}

// The console has no list route: the events stream opens with subagents-all and monitors-all.
func (r *Remote) Subagents(context.Context) (json.RawMessage, error) { return nil, nil }
func (r *Remote) Monitors(context.Context) (json.RawMessage, error)  { return nil, nil }

// watchKind is the change an event of the desktop or the console's stream carries, if it is a watch.
func watchKind(name string) (Kind, bool) {
	switch name {
	case "terminal:subagents", "subagents", "subagents-all":
		return SubagentsChanged, true
	case "terminal:monitors", "monitors", "monitors-all":
		return MonitorsChanged, true
	case "use:signal", "use":
		return UseSignalChanged, true
	case "hitl:open":
		return NoteOpened, true
	case "browser:native-run":
		return NativeRunAsked, true
	case "use:remote-host":
		return RemoteHostChanged, true
	case "unlock-grants":
		return UnlockGrantsChanged, true
	case "listen:event":
		return ListenChanged, true
	}
	return shellKind(name)
}
