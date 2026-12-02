package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// WorkspaceCreate is the workspace door shared by the desktop and console.
type WorkspaceCreate interface {
	CheckWorkspace(context.Context, string, string) (WorkspaceCheck, error)
	CreateWorkspace(context.Context, string, string, string) (json.RawMessage, error)
	WorkspaceTemplates(context.Context) ([]WorkspaceTemplate, error)
}

type WorkspaceCheck struct {
	OK           bool     `json:"ok"`
	Reason       string   `json:"reason"`
	Notes        []string `json:"notes"`
	SuggestedDir string   `json:"suggestedDir"`
}

// WorkspaceTemplate is a saved team as team:list / GET /api/teams answers it
// (TeamMeta): its name, its shape, and what templateLabel reads.
type WorkspaceTemplate struct {
	Name          string     `json:"name"`
	SavedAt       float64    `json:"savedAt,omitempty"`
	TerminalCount int        `json:"terminalCount,omitempty"`
	Preview       *TeamGraph `json:"preview,omitempty"`
}

func (o *Owner) CheckWorkspace(ctx context.Context, name, dir string) (WorkspaceCheck, error) {
	var result WorkspaceCheck
	data, err := o.invoke(ctx, "workspace:check", name, dir)
	if err == nil {
		err = json.Unmarshal(data, &result)
	}
	return result, err
}

func (o *Owner) CreateWorkspace(ctx context.Context, name, dir, team string) (json.RawMessage, error) {
	return o.invoke(ctx, "workspace:create", name, dir, team)
}

func (o *Owner) WorkspaceTemplates(ctx context.Context) ([]WorkspaceTemplate, error) {
	var templates []WorkspaceTemplate
	data, err := o.invoke(ctx, "team:list")
	if err == nil {
		err = json.Unmarshal(data, &templates)
	}
	return templates, err
}

func (r *Remote) CheckWorkspace(ctx context.Context, name, dir string) (WorkspaceCheck, error) {
	var result WorkspaceCheck
	err := r.API.Do(ctx, http.MethodPost, "/api/workspaces/check", map[string]string{"name": name, "dir": dir}, &result)
	return result, err
}

func (r *Remote) CreateWorkspace(ctx context.Context, name, dir, team string) (json.RawMessage, error) {
	var data json.RawMessage
	body := map[string]string{"name": name, "dir": dir}
	if team != "" {
		body["team"] = team
	}
	if err := r.API.Do(ctx, http.MethodPost, "/api/workspaces", body, &data); err != nil {
		return nil, err
	}
	var scope struct{ Seat string }
	if err := json.Unmarshal(data, &scope); err != nil {
		return nil, err
	}
	r.mu.Lock()
	r.setSeat(scope.Seat)
	r.mu.Unlock()
	return data, nil
}

func (r *Remote) WorkspaceTemplates(ctx context.Context) ([]WorkspaceTemplate, error) {
	var templates []WorkspaceTemplate
	err := r.API.Get(ctx, "/api/teams", &templates)
	return templates, err
}
