package source

import (
	"context"
	"encoding/json"
	"errors"
)

// The shell's channels (M16): the ⋯ menu's switches (update-check, usage data,
// notifications, sealed only), the event log's live feed (the toasts), the
// doors that moved to another Mac (D14) and the terminals' login (old-login).
// Each is the desktop owner's alone: the preload has these calls and a phone
// or a served page has not, so a Remote implements none of them and the rows
// and cards are simply not there (as in the renderer).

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

// UpdateCheck is update:status, update:set, update:restart and shell:openExternal (UpdateRow.tsx).
type UpdateCheck interface {
	// UpdateStatus is the raw status, or null on a build with no check (parseUpdateStatus reads it).
	UpdateStatus(context.Context) (json.RawMessage, error)
	SetUpdateCheck(context.Context, bool) error
	RestartToUpdate(context.Context) error
	OpenExternal(context.Context, string) error
}

// UpdateChannelSettings changes the desktop owner's update feed or checks it once.
type UpdateChannelSettings interface {
	SetUpdateChannel(context.Context, string) error
	CheckUpdateNow(context.Context) error
}

// TelemetryStatus is shared/funnel-events.ts · TelemetryStatus.
type TelemetryStatus struct {
	On     bool `json:"on"`
	Locked bool `json:"locked"`
}

// Telemetry is telemetry:status and telemetry:set (TelemetryRow.tsx).
type Telemetry interface {
	TelemetryStatus(context.Context) (*TelemetryStatus, error)
	SetTelemetry(context.Context, bool) (*TelemetryStatus, error)
}

// Notifications is notify:get and notify:set (notify-switch.ts): on, off, or null (not decided here).
type Notifications interface {
	NotificationsOn(context.Context) (*bool, error)
	SetNotifications(context.Context, bool) error
}

// SealedOnly is seal:sealed-only and seal:set-sealed-only (SealedOnlyRow.tsx).
type SealedOnly interface {
	SealedOnly(context.Context) (bool, error)
	SetSealedOnly(context.Context, bool) (bool, error)
}

// MovedDoor is one door of this Mac that another of the account's now serves.
type MovedDoor struct {
	Slug string `json:"slug"`
	Team string `json:"team"`
	By   string `json:"by"`
}

// Doors is serving:moved, serving:take-back and serving:moved-clear (DoorMovedNotice.tsx).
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
}

// TerminalSessions is terminals:session (TerminalSessionNotice.tsx).
type TerminalSessions interface {
	TerminalSession(context.Context) (*TerminalSession, error)
}

func (o *Owner) UpdateStatus(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "update:status")
}

func (o *Owner) SetUpdateCheck(ctx context.Context, on bool) error {
	_, err := o.Link.Invoke(ctx, "update:set", on)
	return err
}

func (o *Owner) SetUpdateChannel(ctx context.Context, channel string) error {
	_, err := o.Link.Invoke(ctx, "update:set-channel", channel)
	return err
}

func (o *Owner) CheckUpdateNow(ctx context.Context) error {
	_, err := o.Link.Invoke(ctx, "update:check-now")
	return err
}

func (o *Owner) RestartToUpdate(ctx context.Context) error {
	_, err := o.Link.Invoke(ctx, "update:restart")
	return err
}

func (o *Owner) OpenExternal(ctx context.Context, url string) error {
	_, err := o.Link.Invoke(ctx, "shell:openExternal", url)
	return err
}

func (o *Owner) TelemetryStatus(ctx context.Context) (*TelemetryStatus, error) {
	return o.telemetry(o.invoke(ctx, "telemetry:status"))
}

func (o *Owner) SetTelemetry(ctx context.Context, on bool) (*TelemetryStatus, error) {
	return o.telemetry(o.invoke(ctx, "telemetry:set", on))
}

func (o *Owner) telemetry(raw json.RawMessage, err error) (*TelemetryStatus, error) {
	if err != nil {
		return nil, err
	}
	var st *TelemetryStatus
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return st, nil
}

func (o *Owner) NotificationsOn(ctx context.Context) (*bool, error) {
	raw, err := o.invoke(ctx, "notify:get")
	if err != nil {
		return nil, err
	}
	var on *bool
	json.Unmarshal(raw, &on)
	return on, nil
}

func (o *Owner) SetNotifications(ctx context.Context, on bool) error {
	_, err := o.Link.Invoke(ctx, "notify:set", on)
	return err
}

func (o *Owner) SealedOnly(ctx context.Context) (bool, error) {
	return o.sealed(o.invoke(ctx, "seal:sealed-only"))
}

func (o *Owner) SetSealedOnly(ctx context.Context, on bool) (bool, error) {
	return o.sealed(o.invoke(ctx, "seal:set-sealed-only", on))
}

func (o *Owner) sealed(raw json.RawMessage, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	var on bool
	if err := json.Unmarshal(raw, &on); err != nil {
		return false, errors.New("seal: not a boolean")
	}
	return on, nil
}

func (o *Owner) DoorsMoved(ctx context.Context) ([]MovedDoor, error) {
	raw, err := o.invoke(ctx, "serving:moved")
	if err != nil {
		return nil, err
	}
	var doors []MovedDoor
	return doors, json.Unmarshal(raw, &doors)
}

func (o *Owner) TakeBackDoor(ctx context.Context, slug string) (bool, error) {
	raw, err := o.invoke(ctx, "serving:take-back", slug)
	if err != nil {
		return false, err
	}
	var back struct {
		OK bool `json:"ok"`
	}
	json.Unmarshal(raw, &back)
	return back.OK, nil
}

func (o *Owner) ClearMovedDoor(ctx context.Context, slug string) error {
	_, err := o.Link.Invoke(ctx, "serving:moved-clear", slug)
	return err
}

func (o *Owner) TerminalSession(ctx context.Context) (*TerminalSession, error) {
	raw, err := o.invoke(ctx, "terminals:session")
	if err != nil {
		return nil, err
	}
	var st *TerminalSession
	return st, json.Unmarshal(raw, &st)
}
