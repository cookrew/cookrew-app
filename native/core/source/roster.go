package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

type RosterAgent struct {
	ID, Name, Preset, Role, Cwd, WorkspaceID, WorkspaceName string
	SpawnedAt                                               int64
	Orch, Active                                            bool
}

type BoardTurn struct {
	TerminalID     string
	TurnIndex      int
	Title, Snippet string
}

type Roster interface {
	Roster(context.Context) ([]RosterAgent, error)
	RecoverAgent(context.Context, string) (AgentRecovery, error)
}

type TurnSearch interface {
	SearchTurns(context.Context, string) ([]BoardTurn, error)
}

type AgentRecovery struct {
	OK, Exact, Spawned, Forked   bool
	Name, WorkspaceName, Blocked string
}

func (r *Remote) Roster(ctx context.Context) ([]RosterAgent, error) {
	var result struct{ Agents []RosterAgent }
	err := r.API.Get(ctx, "/api/agents", &result)
	return result.Agents, err
}

func (r *Remote) RecoverAgent(ctx context.Context, id string) (AgentRecovery, error) {
	var result AgentRecovery
	err := r.API.Do(ctx, http.MethodPost, "/api/agents/"+url.PathEscape(id)+"/recover", nil, &result)
	return result, err
}

// SearchTurns is the board's search in agents' turns (GET /api/turns/search): scanned on the
// machine, matches back with a capped snippet. A machine that predates the route (404, or 503
// where it is not wired) has no hits to give: the board still finds names.
func (r *Remote) SearchTurns(ctx context.Context, query string) ([]BoardTurn, error) {
	var out struct {
		Turns []BoardTurn `json:"turns"`
	}
	err := r.API.Get(ctx, "/api/turns/search?"+url.Values{"q": {query}, "limit": {"100"}}.Encode(), &out)
	var refused *api.HTTPError
	if errors.As(err, &refused) && (refused.Status == http.StatusNotFound || refused.Status == http.StatusServiceUnavailable) {
		return nil, nil
	}
	return out.Turns, err
}

func ownerResult[T any](ctx context.Context, o *Owner, method string, args ...any) (T, error) {
	var result T
	raw, err := o.invoke(ctx, method, args...)
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}
	return result, err
}
