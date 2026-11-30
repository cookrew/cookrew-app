// Package source is where the UI's data comes from, one interface with two
// ends, as the renderer has api.ts (IPC) and remote-api.ts (HTTP):
//
//   - Owner: the desktop app, over the owner link to its own cookrewd
//     (the preload's ipcRenderer channels, src/preload/index.ts);
//   - Remote: the console (and a phone), over HTTP + SSE to a machine.
package source

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// Kind names a change the UI follows.
type Kind string

const (
	// WorkspaceChanged carries the focused workspace's state.
	WorkspaceChanged Kind = "workspace"
	// WorkspacesChanged carries the list of workspaces.
	WorkspacesChanged Kind = "workspaces"
	// LinkChanged carries an api.StreamState (Remote) or "live"/"failed" (Owner).
	LinkChanged Kind = "link"
)

// Change is one update from the source. Payload is raw JSON (Link: a JSON string).
type Change struct {
	Kind    Kind
	Payload json.RawMessage
}

// Source is the UI's data.
type Source interface {
	// Workspace is the focused workspace's state.
	Workspace(ctx context.Context) (json.RawMessage, error)
	// Workspaces is the list of workspaces.
	Workspaces(ctx context.Context) (json.RawMessage, error)
	// Follow delivers changes until ctx ends. It runs on its own goroutine.
	Follow(ctx context.Context, fn func(Change))
}

func raw(v any) (json.RawMessage, error) { return json.Marshal(v) }

// Owner reads the desktop's own daemon over the owner link.
type Owner struct {
	Link *ownerlink.Link

	mu        sync.Mutex
	listeners []func(Change)
}

// NewOwner wraps a link. Pass Owner.Dispatch as the link's event function.
func NewOwner() *Owner { return &Owner{} }

// Dispatch routes the daemon's owner-window events to followers
// (ownerlink.EventFunc).
func (o *Owner) Dispatch(channel string, args []any) {
	var kind Kind
	switch channel {
	case "workspace:state":
		kind = WorkspaceChanged
	case "workspace:list":
		kind = WorkspacesChanged
	default:
		return
	}
	var payload any
	if len(args) > 0 {
		payload = args[0]
	}
	b, err := raw(payload)
	if err != nil {
		return
	}
	o.mu.Lock()
	ls := append([]func(Change){}, o.listeners...)
	o.mu.Unlock()
	for _, fn := range ls {
		fn(Change{Kind: kind, Payload: b})
	}
}

func (o *Owner) invoke(ctx context.Context, channel string, args ...any) (json.RawMessage, error) {
	v, err := o.Link.Invoke(ctx, channel, args...)
	if err != nil {
		return nil, err
	}
	return raw(v)
}

func (o *Owner) Workspace(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "workspace:get")
}

func (o *Owner) Workspaces(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "workspace:list")
}

func (o *Owner) Follow(ctx context.Context, fn func(Change)) {
	o.mu.Lock()
	o.listeners = append(o.listeners, fn)
	idx := len(o.listeners) - 1
	o.mu.Unlock()
	link, _ := raw(string(api.Live))
	fn(Change{Kind: LinkChanged, Payload: link})
	select {
	case <-ctx.Done():
	case <-o.Link.Done():
		failed, _ := raw(string(api.Failed))
		fn(Change{Kind: LinkChanged, Payload: failed})
	}
	o.mu.Lock()
	o.listeners[idx] = func(Change) {}
	o.mu.Unlock()
}

// Remote reads a machine over HTTP and its shared event stream.
type Remote struct{ API *api.Client }

func (r *Remote) get(ctx context.Context, path string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Get(ctx, path, &out)
	return out, err
}

func (r *Remote) Workspace(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/state")
}

func (r *Remote) Workspaces(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/workspaces")
}

func (r *Remote) Follow(ctx context.Context, fn func(Change)) {
	r.API.Events(ctx, api.StreamOptions{
		Path: "/api/events",
		OnEvent: func(e api.Event) {
			switch e.Name {
			case "workspace":
				fn(Change{Kind: WorkspaceChanged, Payload: e.Data})
			case "workspaces":
				fn(Change{Kind: WorkspacesChanged, Payload: e.Data})
			}
		},
		OnState: func(s api.StreamState) {
			b, _ := raw(string(s))
			fn(Change{Kind: LinkChanged, Payload: b})
		},
	})
}
