package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// Model routing (shared/route.ts · RouteState): read, its default model and
// shared MCP set, and RouteChanged when it moves (route; SSE event route).
// The console asks with ?route=2, the schema it reads (route.ts · ROUTE_HTTP_SCHEMA_VERSION).

type Routing interface {
	RouteState(context.Context) (json.RawMessage, error)
	RouteSetDefault(ctx context.Context, model *string) (json.RawMessage, error)
	RouteSetSharedMcp(ctx context.Context, on bool) (json.RawMessage, error)
}

func (r *Remote) RouteState(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/route?route=2")
}

func (r *Remote) RouteSetDefault(ctx context.Context, model *string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPut, "/api/route/default?route=2", map[string]any{"model": model}, &out)
	return out, err
}

func (r *Remote) RouteSetSharedMcp(ctx context.Context, on bool) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPut, "/api/route/shared-mcp?route=2", map[string]any{"on": on}, &out)
	return out, err
}
