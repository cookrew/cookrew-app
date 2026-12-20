package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A ROOM MEMBER'S MAKE ASKS UNTIL IT HEARS (QA 0.8.195: the request died on the way back while the
// sandbox was still starting the agent; the box said "Failed to fetch" and a retry sent the words
// twice). The make names a request id (main/room/room-make.ts): the room answers it at once with
// "making", and asking again with the same id tells how that one stands without making another. So
// the app asks again on "making" and on a lost connection, until the agent is made, the room
// refuses it, or the caller's time runs out.

// ErrRoomStillMaking is a make the room took but had not finished when the caller stopped waiting.
var ErrRoomStillMaking = errors.New("the sandbox is still making that agent")

// roomMakeEvery is how long the app waits between asks about one make.
var roomMakeEvery = time.Second

func (r *Remote) roomMake(ctx context.Context, body map[string]any) (json.RawMessage, error) {
	_, named := body["requestId"]
	making := false
	for {
		var out json.RawMessage
		err := r.API.Do(ctx, http.MethodPost, roomLoosePath, body, &out)
		var said struct {
			ID     string `json:"id"`
			Making bool   `json:"making"`
		}
		switch {
		case err == nil && json.Unmarshal(out, &said) == nil && said.ID != "":
			return out, nil
		case err == nil && said.Making:
			making = true
		case err == nil:
			return out, nil
		case !named || !roomMakeAgain(err):
			return nil, err
		}
		select {
		case <-ctx.Done():
			if making {
				return nil, ErrRoomStillMaking
			}
			return nil, ctx.Err()
		case <-time.After(roomMakeEvery):
		}
	}
}

// roomMakeAgain: a lost connection, or the relay's word that the sandbox did not answer, is asked
// again (the id keeps it one make); the room's own refusal is final.
func roomMakeAgain(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var he *api.HTTPError
	if !errors.As(err, &he) {
		return true
	}
	return he.Status == http.StatusBadGateway || he.Status == http.StatusGatewayTimeout
}
