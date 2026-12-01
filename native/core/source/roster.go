package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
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

func (o *Owner) Roster(ctx context.Context) ([]RosterAgent, error) {
	return ownerResult[[]RosterAgent](ctx, o, "agents:list")
}

func (r *Remote) Roster(ctx context.Context) ([]RosterAgent, error) {
	var result struct{ Agents []RosterAgent }
	err := r.API.Get(ctx, "/api/agents", &result)
	return result.Agents, err
}

func (o *Owner) RecoverAgent(ctx context.Context, id string) (AgentRecovery, error) {
	return ownerResult[AgentRecovery](ctx, o, "agent:recover", id)
}

func (r *Remote) RecoverAgent(ctx context.Context, id string) (AgentRecovery, error) {
	var result AgentRecovery
	err := r.API.Do(ctx, http.MethodPost, "/api/agents/"+url.PathEscape(id)+"/recover", nil, &result)
	return result, err
}

func (o *Owner) SearchTurns(ctx context.Context, query string) ([]BoardTurn, error) {
	return ownerResult[[]BoardTurn](ctx, o, "turn:search", query, 100)
}

func ownerResult[T any](ctx context.Context, o *Owner, method string, args ...any) (T, error) {
	var result T
	raw, err := o.invoke(ctx, method, args...)
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}
	return result, err
}
