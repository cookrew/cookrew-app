package source

import (
	"context"
	"encoding/json"
)

// The watch's pairing, the six words a watch's key and another desktop's key
// are compared by, and a workspace shared into a sandbox device (M13). Each
// answer is the raw JSON the daemon (or the machine, over HTTP) wrote; the app
// reads it (app/watch_logic.go).

// Watch pairs an Apple Watch with the machine: the preload's watchState,
// watchCode, watchInvite and watchForget (watch:*), and remote-api.ts's
// /api/watch/pairing, /code, /invite and /unpair.
type Watch interface {
	WatchState(ctx context.Context) (json.RawMessage, error)
	WatchCode(ctx context.Context) (json.RawMessage, error)
	WatchInvite(ctx context.Context, current string) (json.RawMessage, error)
	WatchForget(ctx context.Context) (json.RawMessage, error)
}

// WatchSeal is the watch's six words, asked of the owner's own Mac only
// (watch:seal-pending, watch:seal-confirm, watch:seal-forget).
type WatchSeal interface {
	WatchSealPending(ctx context.Context) (json.RawMessage, error)
	WatchSealConfirm(ctx context.Context, deviceID, x string) (json.RawMessage, error)
	WatchSealForget(ctx context.Context, deviceID string) (json.RawMessage, error)
}

// SealPeers is the six words of another of the account's desktops, shown when the
// owner asks to compare them (seal:peer-compare, seal:peers-waiting,
// seal:peer-answer). Owner's own computer only.
type SealPeers interface {
	SealPeerCompare(ctx context.Context, deviceID string) (json.RawMessage, error)
	SealPeersWaiting(ctx context.Context) (json.RawMessage, error)
	SealPeerAnswer(ctx context.Context, deviceID, answer string) (json.RawMessage, error)
}

// SandboxShare shares a workspace into a sandbox device and brings its
// changes back (share:start, share:list, share:patch, share:apply). The
// desktop's window only: a phone or a page has none (share-client.ts · shareApiOf).
type SandboxShare interface {
	SandboxShareStart(ctx context.Context, workspaceID, deviceID string, options map[string]any) (json.RawMessage, error)
	SandboxShareList(ctx context.Context, workspaceID string) (json.RawMessage, error)
	SandboxSharePatch(ctx context.Context, workspaceID, deviceID string) (json.RawMessage, error)
	SandboxShareApply(ctx context.Context, workspaceID, deviceID, reviewID string) (json.RawMessage, error)
}

// ---- the desktop's own window

func (o *Owner) WatchState(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:state")
}
func (o *Owner) WatchCode(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:code")
}
func (o *Owner) WatchInvite(ctx context.Context, current string) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:invite", current)
}
func (o *Owner) WatchForget(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:forget")
}
func (o *Owner) WatchSealPending(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:seal-pending")
}
func (o *Owner) WatchSealConfirm(ctx context.Context, deviceID, x string) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:seal-confirm", deviceID, x)
}
func (o *Owner) WatchSealForget(ctx context.Context, deviceID string) (json.RawMessage, error) {
	return o.invoke(ctx, "watch:seal-forget", deviceID)
}
func (o *Owner) SealPeerCompare(ctx context.Context, deviceID string) (json.RawMessage, error) {
	return o.invoke(ctx, "seal:peer-compare", deviceID)
}
func (o *Owner) SealPeersWaiting(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "seal:peers-waiting")
}
func (o *Owner) SealPeerAnswer(ctx context.Context, deviceID, answer string) (json.RawMessage, error) {
	return o.invoke(ctx, "seal:peer-answer", deviceID, answer)
}
func (o *Owner) SandboxShareStart(ctx context.Context, workspaceID, deviceID string, options map[string]any) (json.RawMessage, error) {
	if options == nil {
		options = map[string]any{}
	}
	return o.invoke(ctx, "share:start", workspaceID, deviceID, options)
}
func (o *Owner) SandboxShareList(ctx context.Context, workspaceID string) (json.RawMessage, error) {
	return o.invoke(ctx, "share:list", workspaceID)
}
func (o *Owner) SandboxSharePatch(ctx context.Context, workspaceID, deviceID string) (json.RawMessage, error) {
	return o.invoke(ctx, "share:patch", workspaceID, deviceID)
}
func (o *Owner) SandboxShareApply(ctx context.Context, workspaceID, deviceID, reviewID string) (json.RawMessage, error) {
	return o.invoke(ctx, "share:apply", workspaceID, deviceID, reviewID)
}

// ---- the console (remote-api.ts): the watch's pairing only

func (r *Remote) WatchState(ctx context.Context) (json.RawMessage, error) {
	return r.call(ctx, "GET", "/api/watch/pairing", nil)
}
func (r *Remote) WatchCode(ctx context.Context) (json.RawMessage, error) {
	return r.call(ctx, "POST", "/api/watch/code", map[string]any{})
}
func (r *Remote) WatchInvite(ctx context.Context, current string) (json.RawMessage, error) {
	return r.call(ctx, "POST", "/api/watch/invite", map[string]any{"current": current})
}
func (r *Remote) WatchForget(ctx context.Context) (json.RawMessage, error) {
	return r.call(ctx, "POST", "/api/watch/unpair", map[string]any{})
}
