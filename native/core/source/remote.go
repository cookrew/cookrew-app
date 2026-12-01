package source

import (
	"context"
	"encoding/json"
	"errors"
)

// Remote control of this machine (shared/remote-access.ts): what stands in
// the way of a phone seeing and driving it, and the switch. The desktop's own
// (use:remote-access, use:remote-switch, use:screen-settings, use:remote-restart).

type RemoteBuild struct {
	SettingsName string  `json:"settingsName"`
	StartedFrom  *string `json:"startedFrom,omitempty"`
	SourceBuild  bool    `json:"sourceBuild"`
	Restart      string  `json:"restart"` // self by-hand
	Agents       string  `json:"agents"`  // keep keep-not-served stop
}

type RemoteState struct {
	ID       string      `json:"id"`
	Platform string      `json:"platform"`
	Build    RemoteBuild `json:"build"`
	Then     *string     `json:"then"`
	// The rest of shared/remote-access.ts · RemoteState (use/ reads them).
	Detail     *string  `json:"detail"`
	LastSeenAt *float64 `json:"lastSeenAt"`
	Until      *float64 `json:"until"`
	Waiting    bool     `json:"waiting"`
}

type RemoteAccess struct {
	State   RemoteState `json:"state"`
	Control struct {
		Available     bool     `json:"available"`
		SwitchOn      bool     `json:"switchOn"`
		Accessibility bool     `json:"accessibility"`
		UnlockWords   []string `json:"unlockWords"`
	} `json:"control"`
}

type RemoteControl interface {
	RemoteAccess(context.Context) (*RemoteAccess, error)
	SetRemoteSwitch(context.Context, bool) error
	// OpenScreenSettings opens System Settings at "screen" or "accessibility".
	OpenScreenSettings(context.Context, string) error
	RemoteRestart(context.Context) error
}

// refused reads a {ok:false, error} answer.
func refused(raw json.RawMessage, err error) error {
	if err != nil {
		return err
	}
	var a struct {
		OK    *bool  `json:"ok"`
		Error string `json:"error"`
	}
	if json.Unmarshal(raw, &a) == nil && a.OK != nil && !*a.OK {
		return errors.New(a.Error)
	}
	return nil
}

func (o *Owner) RemoteAccess(ctx context.Context) (*RemoteAccess, error) {
	raw, err := o.invoke(ctx, "use:remote-access")
	if err := refused(raw, err); err != nil {
		return nil, err
	}
	var a RemoteAccess
	if err := json.Unmarshal(raw, &a); err != nil || a.State.ID == "" {
		return nil, err
	}
	return &a, nil
}

func (o *Owner) SetRemoteSwitch(ctx context.Context, on bool) error {
	return refused(o.invoke(ctx, "use:remote-switch", on))
}

func (o *Owner) OpenScreenSettings(ctx context.Context, pane string) error {
	return refused(o.invoke(ctx, "use:screen-settings", pane))
}

func (o *Owner) RemoteRestart(ctx context.Context) error {
	return refused(o.invoke(ctx, "use:remote-restart"))
}

// The console drives another machine; this machine's own switch is not its to flip.
func (r *Remote) RemoteAccess(context.Context) (*RemoteAccess, error) { return nil, nil }
func (r *Remote) SetRemoteSwitch(context.Context, bool) error         { return ErrDesktopOnly }
func (r *Remote) OpenScreenSettings(context.Context, string) error    { return ErrDesktopOnly }
func (r *Remote) RemoteRestart(context.Context) error                 { return ErrDesktopOnly }
