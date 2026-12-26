package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

// Launch settings (main/launch-settings.ts) and Share with my devices
// (main/route/share-keys.ts): the owner's, on every door (main/owner-routes.ts), the shared
// keys inside a sealed session or at the machine itself. The Magpie switches are
// MagpieSwitches'; the other computers' Magpie, Cookrew Cloud models and Magpie's page are
// MagpieGuide's (account_ways.go).

// LaunchSettings is the launch settings, read and saved (/api/machine/launch): the owner's.
type LaunchSettings interface {
	LaunchStatus(context.Context) (*LaunchStatus, error)
	SaveLaunch(context.Context, LaunchChoices) (*LaunchStatus, error)
}

// LaunchChoices is what Save keeps (savedPart): the live Magpie switches save themselves.
type LaunchChoices struct {
	Registry           string `json:"registry"`
	InteractiveBrowser bool   `json:"interactiveBrowser"`
	MultiInstance      bool   `json:"multiInstance"`
	Multiplexer        string `json:"multiplexer"`
}

// LaunchStatus is shared/launch-settings.ts · LaunchStatus.
type LaunchStatus struct {
	Values   LaunchChoices `json:"values"`
	Running  LaunchChoices `json:"running"`
	Pinned   []string      `json:"pinned"`
	Restart  bool          `json:"restart"`
	SignedIn bool          `json:"signedIn"`
}

// LaunchRefused is a save main said no to; Reason is a LaunchSaveFailure.
type LaunchRefused struct{ Reason string }

func (e *LaunchRefused) Error() string { return "launch settings: " + e.Reason }

func (r *Remote) LaunchStatus(ctx context.Context) (*LaunchStatus, error) {
	raw, err := r.owned(ctx, http.MethodGet, "/launch", nil)
	if err != nil || string(raw) == "null" {
		return nil, err
	}
	var st LaunchStatus
	return &st, json.Unmarshal(raw, &st)
}

func (r *Remote) SaveLaunch(ctx context.Context, choices LaunchChoices) (*LaunchStatus, error) {
	raw, err := r.owned(ctx, http.MethodPut, "/launch", choices)
	if err != nil {
		return nil, err
	}
	var a struct {
		OK     bool          `json:"ok"`
		Reason string        `json:"reason"`
		Status *LaunchStatus `json:"status"`
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, err
	}
	if !a.OK || a.Status == nil {
		reason := a.Reason
		if reason == "" {
			reason = "write-failed"
		}
		return nil, &LaunchRefused{reason}
	}
	return a.Status, nil
}

// ShareDevices is route:share-*.
type ShareDevices interface {
	ShareList(context.Context) (*ShareList, error)
	ShareIssue(context.Context, string, float64) (*ShareIssued, error)
	// ShareAct is revoke (a key id), resolve or clear (a pending name), or done (the issued id).
	ShareAct(context.Context, ShareAction, string) error
}

type SharedKey struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Device string  `json:"device"`
	Limit  *string `json:"limit"`
}

type ShareWhere struct {
	OnNetwork bool     `json:"onNetwork"`
	URLs      []string `json:"urls"`
}

type PendingKey struct {
	Name    string `json:"name"`
	Device  string `json:"device"`
	At      string `json:"at"`
	Revoked *struct {
		At   string `json:"at"`
		Left int    `json:"left"`
	} `json:"revoked"`
	Checked *struct {
		At   string `json:"at"`
		Live int    `json:"live"`
	} `json:"checked"`
	Clearable bool `json:"clearable"`
}

// ShareIssued is a key made just now, or one main still holds until Done (handover).
type ShareIssued struct {
	ID     string `json:"id"`
	Device string `json:"device"`
	Key    string `json:"key"`
}

type ShareList struct {
	Keys     []SharedKey  `json:"keys"`
	Where    *ShareWhere  `json:"where"`
	Pending  []PendingKey `json:"pending"`
	Issuing  bool         `json:"issuing"`
	Handover *ShareIssued `json:"handover"`
}

type ShareAction string

const (
	ShareRevoke  ShareAction = "revoke"
	ShareResolve ShareAction = "resolve"
	ShareClear   ShareAction = "clear"
	ShareDone    ShareAction = "done"
)

// shareAnswer is { ok: true, ... } | { ok: false, why }.
type shareAnswer struct {
	OK  bool   `json:"ok"`
	Why string `json:"why"`
}

func (a shareAnswer) err() error {
	if a.OK {
		return nil
	}
	if a.Why != "" {
		return errors.New(a.Why)
	}
	return errors.New("That did not go through. Try again.")
}

func (r *Remote) ShareList(ctx context.Context) (*ShareList, error) {
	raw, err := r.owned(ctx, http.MethodGet, "/route-share", nil)
	if err != nil {
		return nil, err
	}
	var a struct {
		shareAnswer
		ShareList
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, err
	}
	if err := a.err(); err != nil {
		return nil, err
	}
	return &a.ShareList, nil
}

func (r *Remote) ShareIssue(ctx context.Context, device string, dailyUsd float64) (*ShareIssued, error) {
	raw, err := r.owned(ctx, http.MethodPost, "/route-share/issue", map[string]any{"device": device, "dailyUsd": dailyUsd})
	if err != nil {
		return nil, err
	}
	var a struct {
		shareAnswer
		Key    string    `json:"key"`
		Shared SharedKey `json:"shared"`
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, err
	}
	if err := a.err(); err != nil {
		return nil, err
	}
	return &ShareIssued{ID: a.Shared.ID, Device: a.Shared.Device, Key: a.Key}, nil
}

func (r *Remote) ShareAct(ctx context.Context, action ShareAction, id string) error {
	switch action {
	case ShareRevoke, ShareResolve, ShareClear, ShareDone:
	default:
		return errors.New("source: unknown share action")
	}
	raw, err := r.owned(ctx, http.MethodPost, "/route-share/"+string(action), map[string]any{"arg": id})
	if err != nil {
		return err
	}
	var a shareAnswer
	if err := json.Unmarshal(raw, &a); err != nil {
		return err
	}
	return a.err()
}
