package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// RoutingAgents is a machine's harness inventory: the Agents page of Routing
// (agents:page; GET /api/machine/agents).
type RoutingAgents interface {
	RoutingAgentsPage(context.Context) (json.RawMessage, error)
}

// AgentMagpie opens Magpie's own page for an agent, on the machine: its own window's alone,
// where the person sits beside what it opens.
type AgentMagpie interface {
	OpenAgentMagpie(context.Context, string) error
}

func (r *Remote) RoutingAgentsPage(ctx context.Context) (json.RawMessage, error) {
	return r.owned(ctx, http.MethodGet, "/agents", nil)
}

func (o *Owner) OpenAgentMagpie(ctx context.Context, id string) error {
	return refused(o.invoke(ctx, "agents:open-magpie", id))
}
