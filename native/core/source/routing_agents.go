package source

import (
	"context"
	"encoding/json"
)

// RoutingAgents is the desktop's harness inventory and Magpie agent page.
type RoutingAgents interface {
	RoutingAgentsPage(context.Context) (json.RawMessage, error)
	OpenAgentMagpie(context.Context, string) error
}

func (o *Owner) RoutingAgentsPage(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "agents:page")
}

func (o *Owner) OpenAgentMagpie(ctx context.Context, id string) error {
	return refused(o.invoke(ctx, "agents:open-magpie", id))
}
