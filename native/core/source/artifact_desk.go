package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// ArtifactDesk is the person's side of an artifact an agent published, by the
// card that shows it (src/main/artifact-desk.ts): its versions and feedback
// threads, a comment, a reply, a resolve, another version shown, and "Ask to
// read". Each answers the machine's JSON; a refusal is an error in its words.
type ArtifactDesk interface {
	DeskDetail(ctx context.Context, cardID string) (json.RawMessage, error)
	DeskComment(ctx context.Context, cardID string, input map[string]any) (json.RawMessage, error)
	DeskReply(ctx context.Context, threadID, body string) (json.RawMessage, error)
	DeskResolve(ctx context.Context, threadID string, resolve bool) (json.RawMessage, error)
	DeskView(ctx context.Context, cardID string, version int) (json.RawMessage, error)
	DeskAskRead(ctx context.Context, cardID string) (json.RawMessage, error)
}

// deskDo is one of the desk's HTTP calls, a refusal's { error } as the error.
func (r *Remote) deskDo(ctx context.Context, method, path string, in any) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, method, path, in, &out)
	var refused *api.HTTPError
	if errors.As(err, &refused) {
		var said struct {
			Error string `json:"error"`
		}
		if json.Unmarshal([]byte(refused.Body), &said) == nil && said.Error != "" {
			return nil, errors.New(said.Error)
		}
	}
	return out, err
}

// errMemberDesk is what a room member is told of the owner's own acts on an artifact.
var errMemberDesk = errors.New("Only the room's owner does that: hand the artifact back to ask its agent to read")

// A room member's app reaches an artifact through the room's door (src/main/room/room-artifacts.ts).
func deskCard(room bool, cardID, tail string) string {
	if room {
		return "/api/room/artifacts/" + url.PathEscape(cardID) + tail
	}
	return "/api/artifacts/card/" + url.PathEscape(cardID) + tail
}
func deskThread(room bool, threadID, tail string) string {
	if room {
		return "/api/room/artifacts/threads/" + url.PathEscape(threadID) + tail
	}
	return "/api/artifacts/threads/" + url.PathEscape(threadID) + tail
}

func (r *Remote) DeskDetail(ctx context.Context, cardID string) (json.RawMessage, error) {
	return r.deskDo(ctx, http.MethodGet, deskCard(r.RoomLoose, cardID, ""), nil)
}
func (r *Remote) DeskComment(ctx context.Context, cardID string, input map[string]any) (json.RawMessage, error) {
	return r.deskDo(ctx, http.MethodPost, deskCard(r.RoomLoose, cardID, "/threads"), input)
}
func (r *Remote) DeskReply(ctx context.Context, threadID, body string) (json.RawMessage, error) {
	return r.deskDo(ctx, http.MethodPost, deskThread(r.RoomLoose, threadID, "/posts"), map[string]any{"body": body})
}
func (r *Remote) DeskResolve(ctx context.Context, threadID string, resolve bool) (json.RawMessage, error) {
	return r.deskDo(ctx, http.MethodPost, deskThread(r.RoomLoose, threadID, "/status"), map[string]any{"resolve": resolve})
}
func (r *Remote) DeskView(ctx context.Context, cardID string, version int) (json.RawMessage, error) {
	if r.RoomLoose {
		return nil, errMemberDesk
	}
	return r.deskDo(ctx, http.MethodPost, deskCard(false, cardID, "/view"), map[string]any{"version": version})
}
func (r *Remote) DeskAskRead(ctx context.Context, cardID string) (json.RawMessage, error) {
	if r.RoomLoose {
		return nil, errMemberDesk
	}
	return r.deskDo(ctx, http.MethodPost, deskCard(false, cardID, "/ask"), map[string]any{})
}
