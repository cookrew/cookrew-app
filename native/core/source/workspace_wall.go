package source

import (
	"context"
	"encoding/json"
	"net/http"
)

type WorkspaceShot struct {
	Src string `json:"src"`
	At  int64  `json:"at"`
}

type WorkspaceWall interface {
	WorkspaceShots(context.Context) (map[string]WorkspaceShot, error)
	RenameWorkspace(context.Context, string, string) error
	SetWorkspaceIcon(context.Context, string, string) error
}

func (o *Owner) WorkspaceShots(ctx context.Context) (map[string]WorkspaceShot, error) {
	var shots map[string]WorkspaceShot
	data, err := o.invoke(ctx, "workspace:shots")
	if err == nil {
		err = json.Unmarshal(data, &shots)
	}
	return shots, err
}

func (r *Remote) WorkspaceShots(ctx context.Context) (map[string]WorkspaceShot, error) {
	var shots map[string]WorkspaceShot
	err := r.API.Get(ctx, "/api/workspaces/shots", &shots)
	return shots, err
}

func (o *Owner) RenameWorkspace(ctx context.Context, id, name string) error {
	_, err := o.Link.Invoke(ctx, "workspace:rename", id, name)
	return err
}

func (o *Owner) SetWorkspaceIcon(ctx context.Context, id, icon string) error {
	_, err := o.Link.Invoke(ctx, "workspace:icon", id, icon)
	return err
}

func (r *Remote) RenameWorkspace(ctx context.Context, id, name string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/workspaces/rename", map[string]string{"id": id, "name": name}, nil)
}

func (r *Remote) SetWorkspaceIcon(ctx context.Context, id, icon string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/workspaces/icon", map[string]string{"id": id, "icon": icon}, nil)
}
