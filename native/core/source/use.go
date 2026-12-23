package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The window picker and the remote desk (renderer/src/use/): what can be
// shared, the card it makes, and who drives. Answers are raw JSON: the app
// reads them as the renderer does (parseRemoteState and friends), never
// trusting their shape.
//
// The desktop's own: use:sources, use:open-source, use:remote-control,
// use:remote-stop, use:remote-host (+ the use:remote-host push).
// The console's (remote-api.ts): /api/use/sources[/open|/access|/control|
// /settings|/restart|/wake|/unlock/begin|/unlock] and /api/unlock-grants/*.

const (
	// RemoteHostChanged carries a RemoteHostView: who is on this machine (desktop only).
	RemoteHostChanged Kind = "remote-host"
	// UnlockGrantsChanged carries {waiting: n}: devices asking to unlock (console only).
	UnlockGrantsChanged Kind = "unlock-grants"
	// UseSignalChanged carries one UseSignal (shared/use-signal.ts): an agent acted on a
	// card. The desktop's owner link names it use:signal, the console's stream "use".
	UseSignalChanged Kind = "use-signal"
	// BrowserStepFrame carries the local owner's screenshot for a browser command.
	BrowserStepFrame Kind = "browser-step-frame"
)

const useSourcesPath = "/api/use/sources"
const unlockGrantPath = "/api/unlock-grants"

// UseDesk is the use/ surface. Every method answers what the renderer's
// cookrew() method resolves to; a refusal is an answer ({ok:false,error}),
// not an error, where the renderer reads it so.
type UseDesk interface {
	UseSources(ctx context.Context) (json.RawMessage, error)
	OpenUseSource(ctx context.Context, pick map[string]any) (json.RawMessage, error)
	// DeskAccess is cookrew().remoteAccess as the reader's own place has it.
	DeskAccess(ctx context.Context) (json.RawMessage, error)
	// RemoteCardControl asks to take (on) or give back control of a card.
	RemoteCardControl(ctx context.Context, card string, on bool) (json.RawMessage, error)
	DeskSettings(ctx context.Context, pane string) (json.RawMessage, error)
	DeskRestart(ctx context.Context) (json.RawMessage, error)
	// DeskWake wakes the display (away only).
	DeskWake(ctx context.Context) (json.RawMessage, error)
	// Away is the reader's side of the glass: true off the Mac's own window.
	Away() bool
}

// HostDesk is what only the Mac's own window has: who is on it, and Stop.
type HostDesk interface {
	RemoteHost(ctx context.Context) (json.RawMessage, error)
	StopRemote(ctx context.Context) (json.RawMessage, error)
}

// UnlockGrants is shared/unlock-grant.ts over the console's routes: setting
// up this browser (ask/reveal/status). Plain relay is fine for these: the
// exchange's words prove nothing stood between. Approving another device
// (pending/decide) is not here on purpose: the renderer only does that on the
// Mac's own page or inside the sealed session (unlock-grant-approve.ts), so a
// relay can neither change the words nor say yes in its place.
type UnlockGrants interface {
	GrantAsk(ctx context.Context, commit string) (json.RawMessage, error)
	GrantReveal(ctx context.Context, id, key, nonce string) (json.RawMessage, error)
	GrantStatus(ctx context.Context, id string) (json.RawMessage, error)
}

// answer turns a transport failure into the renderer's refusal, where it does (.catch(refusal)).
func answer(v json.RawMessage, err error) (json.RawMessage, error) {
	if err != nil {
		return json.Marshal(map[string]any{"ok": false, "error": err.Error()})
	}
	return v, nil
}

// ---- the desktop's own window

func (o *Owner) Away() bool { return false }

func (o *Owner) UseSources(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "use:sources")
}

func (o *Owner) OpenUseSource(ctx context.Context, pick map[string]any) (json.RawMessage, error) {
	return answer(o.invoke(ctx, "use:open-source", pick))
}

func (o *Owner) DeskAccess(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "use:remote-access")
}

func (o *Owner) RemoteCardControl(ctx context.Context, card string, on bool) (json.RawMessage, error) {
	return answer(o.invoke(ctx, "use:remote-control", map[string]any{"card": card, "on": on}))
}

func (o *Owner) DeskSettings(ctx context.Context, pane string) (json.RawMessage, error) {
	return o.invoke(ctx, "use:screen-settings", pane)
}

func (o *Owner) DeskRestart(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "use:remote-restart")
}

// The Mac's own window has no wake: its display is the one in front of it (preload has none).
func (o *Owner) DeskWake(context.Context) (json.RawMessage, error) { return nil, nil }

func (o *Owner) RemoteHost(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "use:remote-host")
}

func (o *Owner) StopRemote(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "use:remote-stop")
}

// ---- the console, through the relay

func (r *Remote) Away() bool { return true }

func (r *Remote) call(ctx context.Context, method, path string, in any) (json.RawMessage, error) {
	r.mu.Lock()
	path = seated(path, r.seat)
	r.mu.Unlock()
	var out json.RawMessage
	err := r.API.Do(ctx, method, path, in, &out)
	return out, err
}

func (r *Remote) UseSources(ctx context.Context) (json.RawMessage, error) {
	return r.call(ctx, "GET", useSourcesPath, nil)
}

func (r *Remote) OpenUseSource(ctx context.Context, pick map[string]any) (json.RawMessage, error) {
	return answer(r.call(ctx, "POST", useSourcesPath+"/open", pick))
}

func (r *Remote) DeskAccess(ctx context.Context) (json.RawMessage, error) {
	return r.call(ctx, "GET", useSourcesPath+"/access", nil)
}

func (r *Remote) RemoteCardControl(ctx context.Context, card string, on bool) (json.RawMessage, error) {
	return answer(r.call(ctx, "POST", useSourcesPath+"/control", map[string]any{"card": card, "on": on}))
}

func (r *Remote) DeskSettings(ctx context.Context, pane string) (json.RawMessage, error) {
	body := map[string]any{}
	if pane != "" {
		body["pane"] = pane
	}
	return r.call(ctx, "POST", useSourcesPath+"/settings", body)
}

func (r *Remote) DeskRestart(ctx context.Context) (json.RawMessage, error) {
	return answer(r.call(ctx, "POST", useSourcesPath+"/restart", map[string]any{}))
}

func (r *Remote) DeskWake(ctx context.Context) (json.RawMessage, error) {
	return answer(r.call(ctx, "POST", useSourcesPath+"/wake", map[string]any{}))
}

// UnlockBegin and Unlock are the Mac's unlock door away from it. The Mac answers them only
// inside the sealed session (use-source-routes.ts · carriesSealProof), and the password in
// them is sealed again to the Mac's own unlock key, so a plain road sees nothing it can use.
func (r *Remote) UnlockBegin(ctx context.Context) (json.RawMessage, error) {
	return doorAnswer(r.call(ctx, "POST", useSourcesPath+"/unlock/begin", map[string]any{}))
}

func (r *Remote) Unlock(ctx context.Context, sealed string) (json.RawMessage, error) {
	return doorAnswer(r.call(ctx, "POST", useSourcesPath+"/unlock", map[string]any{"sealed": sealed}))
}

// UnlockForget gives back the id of a password this device remembered as a box: the Mac
// then takes that box no more (unlock-remembered.ts · drop). Inside the sealed session only.
func (r *Remote) UnlockForget(ctx context.Context, id string) (json.RawMessage, error) {
	return doorAnswer(r.call(ctx, "POST", useSourcesPath+"/unlock/forget", map[string]any{"id": id}))
}

// doorAnswer is answer, keeping the Mac's own {ok:false,error} when it refused with a status.
func doorAnswer(v json.RawMessage, err error) (json.RawMessage, error) {
	var he *api.HTTPError
	if errors.As(err, &he) {
		var said struct {
			OK    *bool  `json:"ok"`
			Error string `json:"error"`
		}
		if json.Unmarshal([]byte(he.Body), &said) == nil && said.OK != nil && !*said.OK && said.Error != "" {
			return json.RawMessage(he.Body), nil
		}
	}
	return answer(v, err)
}

func (r *Remote) GrantAsk(ctx context.Context, commit string) (json.RawMessage, error) {
	return r.call(ctx, "POST", unlockGrantPath+"/ask", map[string]any{"commit": commit})
}

func (r *Remote) GrantReveal(ctx context.Context, id, key, nonce string) (json.RawMessage, error) {
	return r.call(ctx, "POST", unlockGrantPath+"/reveal", map[string]any{"id": id, "key": key, "nonce": nonce})
}

func (r *Remote) GrantStatus(ctx context.Context, id string) (json.RawMessage, error) {
	return r.call(ctx, "GET", unlockGrantPath+"/status?id="+url.QueryEscape(id), nil)
}
