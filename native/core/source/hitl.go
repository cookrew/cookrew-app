package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The HITL book's machine half (shared/hitl-book.ts, main/hitl-marks.ts): a
// reply read on the tracker, the machine's one starting point, and the owner's
// marks written to its activity log as rows. The desktop asks its shell (the
// preload's turnSeen, hitlCutoff, hitlMarks); a page asks the machine's API.

// HitlBook is what the bar asks of its machine about the faces it shows.
type HitlBook interface {
	// TurnSeen reads an agent's reply (turn:seen; POST /api/terminal/:id/seen).
	TurnSeen(ctx context.Context, id string) error
	// HitlCutoff is the machine's starting point: changes at or before it are not news.
	HitlCutoff(ctx context.Context) (float64, error)
	// HitlMarks writes the owner's marks (≤ 200, shared/hitl-book.ts · HitlMark).
	HitlMarks(ctx context.Context, marks []map[string]any) error
	// ReadHitlBook is the machine's book as one answer, {cutoff, rows}
	// (hitl:book; GET /api/hitl/book): rows every surface folds (compactBook).
	ReadHitlBook(ctx context.Context) (json.RawMessage, error)
}

// ReplyReader acknowledges the completed checkpoint shown in Chat, not
// whatever turn happens to be current when the Mac receives the request.
type ReplyReader interface {
	// ReplySeen answers ErrReplySeenUnsupported on a Mac that predates the
	// route (it wrote nothing), so the caller may use the older acknowledgement.
	ReplySeen(ctx context.Context, id string, reply TurnRecord) error
}

// ErrReplySeenUnsupported is a Mac whose /reply-seen route does not exist.
var ErrReplySeenUnsupported = errors.New("this Mac cannot save an exact read mark")

func (o *Owner) ReadHitlBook(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "hitl:book")
}

func (r *Remote) ReadHitlBook(ctx context.Context) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Get(ctx, "/api/hitl/book", &out)
	return out, err
}

func (o *Owner) TurnSeen(_ context.Context, id string) error {
	if o.Link == nil {
		return errors.New("no shell")
	}
	return o.Link.Send("turn:seen", id)
}

func (o *Owner) HitlCutoff(ctx context.Context) (float64, error) {
	raw, err := o.invoke(ctx, "hitl:cutoff")
	if err != nil {
		return 0, err
	}
	var at float64
	if err := json.Unmarshal(raw, &at); err != nil {
		return 0, err
	}
	return at, nil
}

func (o *Owner) HitlMarks(ctx context.Context, marks []map[string]any) error {
	_, err := o.invoke(ctx, "hitl:marks", map[string]any{"marks": marks})
	return err
}

func (r *Remote) TurnSeen(ctx context.Context, id string) error {
	var out json.RawMessage
	return r.API.Do(ctx, http.MethodPost, "/api/terminal/"+url.PathEscape(id)+"/seen", map[string]any{}, &out)
}

func (r *Remote) ReplySeen(ctx context.Context, id string, reply TurnRecord) error {
	type checkpointRef struct {
		UUID      string  `json:"uuid,omitempty"`
		Index     int     `json:"index"`
		StartedAt float64 `json:"startedAt"`
	}
	ref := checkpointRef{UUID: reply.UUID, Index: reply.Index, StartedAt: reply.StartedAt}
	var out struct {
		Checkpoint checkpointRef `json:"checkpoint"`
		SeenAt     float64       `json:"seenAt"`
	}
	if err := r.API.Do(ctx, http.MethodPost, terminalPath(id, "/reply-seen"), ref, &out); err != nil {
		var httpErr *api.HTTPError
		if errors.As(err, &httpErr) && (httpErr.Status == http.StatusNotFound || httpErr.Status == http.StatusMethodNotAllowed) {
			return ErrReplySeenUnsupported
		}
		return err
	}
	// The machine confirms the checkpoint by the SAME identity this read named:
	// the uuid when there is one, else its index and start. Its copy may number
	// the turn differently — the stream Chat read and the tracker's mirror count
	// checkpoints apart, and the stream is the one the owner tapped (owner 12-11:
	// every reply on an agent whose numbering drifted came back "Could not mark
	// the reply read" although the Mac had saved it). The echo may also carry a
	// uuid this read did not name: it is still the same exchange.
	confirmed := out.SeenAt > 0
	if ref.UUID != "" {
		confirmed = confirmed && out.Checkpoint.UUID == ref.UUID
	} else {
		confirmed = confirmed && out.Checkpoint.Index == ref.Index && out.Checkpoint.StartedAt == ref.StartedAt
	}
	if !confirmed {
		return errors.New("the machine did not confirm the read mark")
	}
	return nil
}

func (r *Remote) HitlCutoff(ctx context.Context) (float64, error) {
	var out struct {
		Cutoff *float64 `json:"cutoff"`
	}
	if err := r.API.Get(ctx, "/api/hitl/cutoff", &out); err != nil {
		return 0, err
	}
	if out.Cutoff == nil {
		return 0, errors.New("no cutoff in the answer")
	}
	return *out.Cutoff, nil
}

func (r *Remote) HitlMarks(ctx context.Context, marks []map[string]any) error {
	var out json.RawMessage
	return r.API.Do(ctx, http.MethodPost, "/api/hitl/marks", map[string]any{"marks": marks}, &out)
}
