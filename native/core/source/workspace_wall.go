package source

import (
	"context"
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

func (r *Remote) WorkspaceShots(ctx context.Context) (map[string]WorkspaceShot, error) {
	var shots map[string]WorkspaceShot
	err := r.API.Get(ctx, "/api/workspaces/shots", &shots)
	return shots, err
}

func (r *Remote) RenameWorkspace(ctx context.Context, id, name string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/workspaces/rename", map[string]string{"id": id, "name": name}, nil)
}

func (r *Remote) SetWorkspaceIcon(ctx context.Context, id, icon string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/workspaces/icon", map[string]string{"id": id, "icon": icon}, nil)
}
