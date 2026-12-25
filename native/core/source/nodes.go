package source

import (
	"context"
	"net/http"
	"net/url"
)

// Nodes changes a canvas card (node:update; POST /api/nodes/:id).
type Nodes interface {
	UpdateNode(ctx context.Context, id string, patch map[string]any) error
}

func (r *Remote) UpdateNode(ctx context.Context, id string, patch map[string]any) error {
	return r.API.Do(ctx, http.MethodPost, "/api/nodes/"+url.PathEscape(id), patch, nil)
}
