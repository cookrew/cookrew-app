package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

// WorkspaceFork is a worktree a workspace was forked onto (shared/workspace-door.ts).
type WorkspaceFork struct {
	Worktree  string `json:"worktree"`
	Branch    string `json:"branch"`
	Removable bool   `json:"removable"`
	Reason    string `json:"reason,omitempty"`
}

// WorkspaceRemovePlan is what removing a workspace will do, said before it is done.
type WorkspaceRemovePlan struct {
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Stops    []string        `json:"stops"`
	Notes    int             `json:"notes"`
	Browsers int             `json:"browsers"`
	Keeps    []string        `json:"keeps"`
	Forks    []WorkspaceFork `json:"forks"`
}

// WorkspaceRemoval asks what a removal does, and does it. The answer's
// notice says what stayed behind ("" when everything went).
type WorkspaceRemoval interface {
	WorkspaceRemovePlan(context.Context, string) (WorkspaceRemovePlan, error)
	RemoveWorkspace(ctx context.Context, id string, worktree bool) (notice string, err error)
}

func decodePlan(data json.RawMessage, err error) (WorkspaceRemovePlan, error) {
	var plan WorkspaceRemovePlan
	if err == nil {
		err = json.Unmarshal(data, &plan)
	}
	return plan, err
}

func noticeOf(data json.RawMessage) string {
	var answer struct {
		Notice string `json:"notice"`
	}
	json.Unmarshal(data, &answer)
	return answer.Notice
}

func (o *Owner) WorkspaceRemovePlan(ctx context.Context, id string) (WorkspaceRemovePlan, error) {
	return decodePlan(o.invoke(ctx, "workspace:removePlan", id))
}

func (o *Owner) RemoveWorkspace(ctx context.Context, id string, worktree bool) (string, error) {
	data, err := o.invoke(ctx, "workspace:remove", id, map[string]bool{"worktree": worktree})
	return noticeOf(data), err
}

func (r *Remote) WorkspaceRemovePlan(ctx context.Context, id string) (WorkspaceRemovePlan, error) {
	var data json.RawMessage
	err := r.API.Get(ctx, "/api/workspaces/"+url.PathEscape(id)+"/plan", &data)
	return decodePlan(data, err)
}

func (r *Remote) RemoveWorkspace(ctx context.Context, id string, worktree bool) (string, error) {
	path := "/api/workspaces/" + url.PathEscape(id)
	if worktree {
		path += "?worktree=1"
	}
	var data json.RawMessage
	err := r.API.Do(ctx, http.MethodDelete, path, nil, &data)
	return noticeOf(data), err
}
