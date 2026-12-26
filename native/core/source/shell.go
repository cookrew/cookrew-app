package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The shell's channels (M16): the ⋯ menu's switches (update-check, usage data,
// notifications, sealed only), the event log's live feed (the toasts), the
// doors that moved to another Mac (D14) and the terminals' login (old-login).
// The update check, the event log's live feed and the terminals' restart button's push are the
// desktop's own window's; the usage data and notification switches and the doors that moved
// are the owner's on every door (main/owner-routes.ts), so their rows and cards stand
// wherever the owner's machine is shown.

const (
	// EventLogged carries one CookrewEvent (event:new; renderer/src/event-log.ts).
	EventLogged Kind = "event"
	// UpdateStatusChanged carries an UpdateStatus (update:status).
	UpdateStatusChanged Kind = "update-status"
	// DoorMoved carries one {slug, team, by} (serving:moved).
	DoorMoved Kind = "serving-moved"
)

// shellKind is the change a shell channel carries, if it is one.
func shellKind(name string) (Kind, bool) {
	switch name {
	case "event:new":
		return EventLogged, true
	case "update:status":
		return UpdateStatusChanged, true
	case "serving:moved":
		return DoorMoved, true
	}
	return "", false
}

// UpdateCheck is update:status, update:set and shell:openExternal (UpdateRow.tsx).
type UpdateCheck interface {
	// UpdateStatus is the raw status, or null on a build with no check (parseUpdateStatus reads it).
	UpdateStatus(context.Context) (json.RawMessage, error)
	SetUpdateCheck(context.Context, bool) error
	OpenExternal(context.Context, string) error
}

// TelemetryStatus is shared/funnel-events.ts · TelemetryStatus.
type TelemetryStatus struct {
	On     bool `json:"on"`
	Locked bool `json:"locked"`
}

// Telemetry is the usage count's switch (/api/machine/telemetry; TelemetryRow.tsx).
type Telemetry interface {
	TelemetryStatus(context.Context) (*TelemetryStatus, error)
	SetTelemetry(context.Context, bool) (*TelemetryStatus, error)
}

// Notifications is whether this machine tells the person (/api/machine/notifications; notify-switch.ts): on, off, or null (not decided here).
type Notifications interface {
	NotificationsOn(context.Context) (*bool, error)
	SetNotifications(context.Context, bool) error
}

// MovedDoor is one door of this Mac that another of the account's now serves.
type MovedDoor struct {
	Slug string `json:"slug"`
	Team string `json:"team"`
	By   string `json:"by"`
}

// Doors is the served doors another machine took, one taken back and its notice cleared
// (/api/machine/doors/…; DoorMovedNotice.tsx).
type Doors interface {
	DoorsMoved(context.Context) ([]MovedDoor, error)
	// TakeBackDoor answers whether the door came back.
	TakeBackDoor(context.Context, string) (bool, error)
	ClearMovedDoor(context.Context, string) error
}

// TerminalSession is main/terminal-session.ts's answer: whether the terminals'
// herdr server predates this macOS login.
type TerminalSession struct {
	Stale           bool     `json:"stale"`
	ServerPid       *float64 `json:"serverPid"`
	ServerStartedAt *float64 `json:"serverStartedAt"`
	LoginAt         *float64 `json:"loginAt"`
	// Recovery is herdr-stale-recovery.ts's state: none, waiting (agents
	// mid-turn hold the restart back), restarting, or app-old (Cookrew itself
	// predates this login). Busy is how many agents hold it back.
	Recovery string   `json:"recovery"`
	Busy     *float64 `json:"busy"`
}

// TerminalSessions is the terminals' login (/api/terminal-session; TerminalSessionNotice.tsx),
// and its restart: a herdr server in this login now.
type TerminalSessions interface {
	TerminalSession(context.Context) (*TerminalSession, error)
	TerminalRestart(context.Context) (*TerminalSession, error)
}

func (o *Owner) UpdateStatus(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "update:status")
}

func (o *Owner) SetUpdateCheck(ctx context.Context, on bool) error {
	_, err := o.Link.Invoke(ctx, "update:set", on)
	return err
}

func (o *Owner) OpenExternal(ctx context.Context, url string) error {
	_, err := o.Link.Invoke(ctx, "shell:openExternal", url)
	return err
}

func (r *Remote) TelemetryStatus(ctx context.Context) (*TelemetryStatus, error) {
	return telemetryOf(r.owned(ctx, http.MethodGet, "/telemetry", nil))
}

func (r *Remote) SetTelemetry(ctx context.Context, on bool) (*TelemetryStatus, error) {
	return telemetryOf(r.owned(ctx, http.MethodPut, "/telemetry", map[string]any{"on": on}))
}

func telemetryOf(raw json.RawMessage, err error) (*TelemetryStatus, error) {
	if err != nil {
		return nil, err
	}
	var st *TelemetryStatus
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return st, nil
}

func (r *Remote) NotificationsOn(ctx context.Context) (*bool, error) {
	raw, err := r.owned(ctx, http.MethodGet, "/notifications", nil)
	if err != nil {
		return nil, err
	}
	var said struct {
		On *bool `json:"on"`
	}
	json.Unmarshal(raw, &said)
	return said.On, nil
}

func (r *Remote) SetNotifications(ctx context.Context, on bool) error {
	_, err := r.owned(ctx, http.MethodPut, "/notifications", map[string]any{"on": on})
	return err
}

func (r *Remote) DoorsMoved(ctx context.Context) ([]MovedDoor, error) {
	raw, err := r.owned(ctx, http.MethodGet, "/doors/moved", nil)
	if err != nil {
		return nil, err
	}
	var doors []MovedDoor
	return doors, json.Unmarshal(raw, &doors)
}

func (r *Remote) TakeBackDoor(ctx context.Context, slug string) (bool, error) {
	raw, err := r.owned(ctx, http.MethodPost, "/doors/take-back", map[string]any{"slug": slug})
	if err != nil {
		return false, err
	}
	var back struct {
		OK bool `json:"ok"`
	}
	json.Unmarshal(raw, &back)
	return back.OK, nil
}

func (r *Remote) ClearMovedDoor(ctx context.Context, slug string) error {
	_, err := r.owned(ctx, http.MethodPost, "/doors/moved-clear", map[string]any{"slug": slug})
	return err
}

// TerminalSession is whether the machine's terminals are from an earlier login (GET
// /api/terminal-session), and TerminalRestart a terminal host in this login now (POST
// /api/terminal-session/restart). A machine with no such route (404), or none wired (503), has
// nothing to say: no notice.
func (r *Remote) TerminalSession(ctx context.Context) (*TerminalSession, error) {
	return r.terminalSession(ctx, http.MethodGet, "/api/terminal-session")
}

func (r *Remote) TerminalRestart(ctx context.Context) (*TerminalSession, error) {
	return r.terminalSession(ctx, http.MethodPost, "/api/terminal-session/restart")
}

func (r *Remote) terminalSession(ctx context.Context, method, path string) (*TerminalSession, error) {
	var st *TerminalSession
	err := r.API.Do(ctx, method, path, nil, &st)
	var refused *api.HTTPError
	if errors.As(err, &refused) && (refused.Status == http.StatusNotFound || refused.Status == http.StatusServiceUnavailable) {
		return nil, nil
	}
	return st, err
}
