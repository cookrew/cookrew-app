package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

type WorkspaceDirectories interface {
	AddWorkspaceDir(context.Context, string, string) error
	RemoveWorkspaceDir(context.Context, string, string) error
	SetPrimaryDir(context.Context, string, string) error
	SetWorkspaceBrief(context.Context, string, string) error
	SetTerminalDir(context.Context, string, string) error
}

func (o *Owner) AddWorkspaceDir(ctx context.Context, id, path string) error {
	_, err := o.Link.Invoke(ctx, "workspace:dir:add", id, path)
	return err
}

func (o *Owner) RemoveWorkspaceDir(ctx context.Context, id, path string) error {
	_, err := o.Link.Invoke(ctx, "workspace:dir:remove", id, path)
	return err
}

func (o *Owner) SetPrimaryDir(ctx context.Context, id, path string) error {
	_, err := o.Link.Invoke(ctx, "workspace:dir:setPrimary", id, path)
	return err
}

func (o *Owner) SetWorkspaceBrief(ctx context.Context, id, brief string) error {
	_, err := o.Link.Invoke(ctx, "workspace:brief", id, brief)
	return err
}

func (o *Owner) SetTerminalDir(ctx context.Context, id, path string) error {
	_, err := o.Link.Invoke(ctx, "terminal:setCwd", id, path)
	return err
}

func (r *Remote) AddWorkspaceDir(ctx context.Context, id, path string) error {
	return r.changeWorkspaceDir(ctx, http.MethodPost, id, "dirs", path)
}

func (r *Remote) RemoveWorkspaceDir(ctx context.Context, id, path string) error {
	return r.changeWorkspaceDir(ctx, http.MethodDelete, id, "dirs", path)
}

func (r *Remote) SetPrimaryDir(ctx context.Context, id, path string) error {
	return r.changeWorkspaceDir(ctx, http.MethodPost, id, "primary", path)
}

func (r *Remote) changeWorkspaceDir(ctx context.Context, method, id, action, path string) error {
	return r.API.Do(ctx, method, "/api/workspaces/"+url.PathEscape(id)+"/"+action, map[string]string{"path": path}, nil)
}

func (r *Remote) SetWorkspaceBrief(ctx context.Context, id, brief string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/workspaces/brief", map[string]string{"id": id, "brief": brief}, nil)
}

func (r *Remote) SetTerminalDir(ctx context.Context, id, path string) error {
	r.mu.Lock()
	endpoint := seated("/api/terminal/"+url.PathEscape(id)+"/cwd", r.seat)
	r.mu.Unlock()
	var answer json.RawMessage
	return r.API.Do(ctx, http.MethodPost, endpoint, map[string]string{"dir": path}, &answer)
}
