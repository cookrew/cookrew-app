package source

import (
	"context"
	"encoding/json"
)

// SandboxHosts is this computer as a sandbox host: the list of the sandboxes it
// runs and the two things one can do with them (routing/sandbox-hosts.ts, served
// by src/main's sandbox-host/ over sandbox:list, sandbox:create, sandbox:destroy).
// Another machine's are asked of it directly (CallMachine · api/sandboxes).
type SandboxHosts interface {
	// SandboxList is the answer the host gives, or null where it makes none.
	SandboxList(ctx context.Context) (json.RawMessage, error)
	// SandboxCreate starts one {name?, firstTask?}: {ok, value: {sandboxId, name}} or why not.
	SandboxCreate(ctx context.Context, input map[string]any) (json.RawMessage, error)
	// SandboxDestroy takes one away: {ok, value: {removedDevice}} or why not.
	SandboxDestroy(ctx context.Context, sandboxID string) (json.RawMessage, error)
}

func (o *Owner) SandboxList(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "sandbox:list")
}

func (o *Owner) SandboxCreate(ctx context.Context, input map[string]any) (json.RawMessage, error) {
	return o.invoke(ctx, "sandbox:create", input)
}

func (o *Owner) SandboxDestroy(ctx context.Context, sandboxID string) (json.RawMessage, error) {
	return o.invoke(ctx, "sandbox:destroy", sandboxID)
}
