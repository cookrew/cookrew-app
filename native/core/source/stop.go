package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// StopAnswer is what became of a Stop, read off the agent's screen and file (main/stop-turn.ts).
type StopAnswer string

const (
	Stopped      StopAnswer = "stopped"
	StillRunning StopAnswer = "still_running" // it did not take the keys
	StopUnknown  StopAnswer = "unknown"       // the keys went in and nothing there can tell
	NotRunning   StopAnswer = "not_running"   // no turn was running; nothing was sent
)

// notRunningSaid is the route's 404 for an agent at rest (main/watch-routes.ts); any other 404 is no word on the agent.
const notRunningSaid = "Terminal not running"

// Stopping is a source that can stop an agent's running turn and say what became of it.
type Stopping interface {
	StopTurn(ctx context.Context, terminalID string) (StopAnswer, error)
}

func (o *Owner) StopTurn(ctx context.Context, terminalID string) (StopAnswer, error) {
	if o.Link == nil {
		return "", errors.New("Cookrew is not connected")
	}
	return ownerResult[StopAnswer](ctx, o, "turn:stop", terminalID)
}

// StopTurn on a machine read over the network. A room member's goes through the room's door
// (RoomStop); the owner's own phone or another machine of the account uses the route a watch has.
func (r *Remote) StopTurn(ctx context.Context, terminalID string) (StopAnswer, error) {
	if r.RoomLoose {
		sure, err := r.RoomStop(ctx, terminalID)
		if err != nil {
			return "", err
		}
		if !sure {
			return StopUnknown, nil
		}
		return Stopped, nil
	}
	raw, err := r.call(ctx, http.MethodPost, "/api/watch/card/"+url.PathEscape(terminalID)+"/stop", map[string]any{})
	if err != nil {
		var he *api.HTTPError
		if errors.As(err, &he) && he.Status == http.StatusConflict {
			return StillRunning, nil
		}
		if errors.As(err, &he) && he.Status == http.StatusNotFound && he.Message() == notRunningSaid {
			return NotRunning, nil
		}
		return "", err
	}
	var said struct {
		Stop StopAnswer `json:"stop"`
	}
	_ = json.Unmarshal(raw, &said)
	if said.Stop == "" {
		return StopUnknown, nil // a machine from before the answer says only that the key went in
	}
	return said.Stop, nil
}
