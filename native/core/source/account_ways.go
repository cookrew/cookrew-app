package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

// Desktop endpoint metadata is returned without the saved key.
type AccessState struct {
	Rows     []struct{ ID, Title, Does string }
	KeyStore string
	Active   *AccessEndpoint
}

type AccessEndpoint struct {
	Protocol, BaseURL, Host, Model string
	Simple                         bool
	Tools                          []string
}

type EndpointForm struct {
	Protocol string `json:"protocol"`
	BaseURL  string `json:"baseUrl"`
	Key      string `json:"key"`
	Model    string `json:"model"`
	Simple   bool   `json:"simple"`
}

type AccessAnswer struct {
	OK         bool
	Field, Why string
	State      *AccessState
	Moved      bool
}

type EndpointAccess interface {
	AccessState(context.Context) (*AccessState, error)
	AccessSave(context.Context, EndpointForm) (*AccessAnswer, error)
	AccessClear(context.Context) (*AccessState, error)
}

func ownerAnswer[T any](o *Owner, ctx context.Context, channel string, args ...any) (*T, error) {
	raw, err := o.invoke(ctx, channel, args...)
	if err != nil {
		return nil, err
	}
	var value *T
	err = json.Unmarshal(raw, &value)
	return value, err
}

func (r *Remote) AccessState(ctx context.Context) (*AccessState, error) {
	return ownedAnswer[AccessState](r, ctx, http.MethodGet, "/access", nil)
}

func (r *Remote) AccessSave(ctx context.Context, form EndpointForm) (*AccessAnswer, error) {
	return ownedAnswer[AccessAnswer](r, ctx, http.MethodPut, "/access", form)
}

func (r *Remote) AccessClear(ctx context.Context) (*AccessState, error) {
	return ownedAnswer[AccessState](r, ctx, http.MethodDelete, "/access", nil)
}

type MagpieValues struct{ Magpie, MagpieRemote bool }

type MagpieLive struct {
	Values *MagpieValues
	Pinned []string
}

type ModelDesktop struct {
	ID, Name, OS, Arch string
	Online             bool
	ProviderID         *string
	// Note says why it is not connected by itself yet (magpie-remote/auto-connect.ts), "" for nothing.
	Note string
}

type ModelDesktops struct {
	SignedIn, Sealed bool
	Forwarder        *int
	Desktops         []ModelDesktop
	// DesktopsKnown is false when the account's desktops could not be read; nil from an older main.
	DesktopsKnown *bool
	// DesktopsWhy says why, in words for the owner.
	DesktopsWhy *string
}

// Unread is why the account's desktops could not be read, "" when they were.
func (m *ModelDesktops) Unread() string {
	if m == nil || m.DesktopsKnown == nil || *m.DesktopsKnown {
		return ""
	}
	if m.DesktopsWhy != nil && *m.DesktopsWhy != "" {
		return *m.DesktopsWhy
	}
	return "Your account’s computers could not be read. Try again."
}

type MagpiePage struct {
	OK, Fresh        bool
	URL, CardID, Why string
}

type AccountFlowAnswer struct {
	OK                   bool
	Why, Reason, Message string
	Value                struct{ Code string }
}

func (a *AccountFlowAnswer) Err(fallback string) error {
	if a != nil {
		if a.OK {
			return nil
		}
		if a.Why != "" {
			return errors.New(a.Why)
		}
		if a.Message != "" {
			return errors.New(a.Message)
		}
		if a.Reason != "" {
			return errors.New(a.Reason)
		}
	}
	return errors.New(fallback)
}

type CloudModels struct {
	On     *bool
	Models []string
	Usage  *CloudModelUsage `json:"-"`
}

type CloudModelUsage struct {
	OK    bool
	Why   string
	Value struct {
		UsedCredit, DailyCredit float64
		Paused                  bool
	}
}

// MagpieSwitches is a machine's two Magpie switches, Use Magpie and Use another computer's
// Magpie (launch-settings:live; /api/machine/launch/live): Launch settings shows them.
type MagpieSwitches interface {
	MagpieLive(context.Context) (*MagpieLive, error)
	SetMagpieLive(context.Context, string, bool) error
}

// MagpieGuide is the account's side of the models guide: the other computers' Magpie, Cookrew
// Cloud's models and Magpie's own page. The desktop's window asks them through its daemon.
type MagpieGuide interface {
	ModelDesktops(context.Context) (*ModelDesktops, error)
	UseModelDesktop(context.Context, ModelDesktop, bool) error
	OpenMagpiePage(context.Context, []string) (*MagpiePage, error)
	CloudModels(context.Context) (*CloudModels, error)
	SetCloudModels(context.Context, bool) error
}

func (r *Remote) MagpieLive(ctx context.Context) (*MagpieLive, error) {
	values, err := ownedAnswer[MagpieValues](r, ctx, http.MethodGet, "/launch/live", nil)
	if err != nil || values == nil {
		return nil, err
	}
	live := &MagpieLive{Values: values}
	status, _ := ownedAnswer[MagpieLive](r, ctx, http.MethodGet, "/launch", nil)
	if status != nil {
		live.Pinned = status.Pinned
	}
	return live, nil
}

func (r *Remote) SetMagpieLive(ctx context.Context, name string, on bool) error {
	a, err := ownedAnswer[AccountFlowAnswer](r, ctx, http.MethodPut, "/launch/live", map[string]bool{name: on})
	if err != nil {
		return err
	}
	return a.Err("The switch could not be saved. Try again.")
}

func (o *Owner) ModelDesktops(ctx context.Context) (*ModelDesktops, error) {
	return ownerAnswer[ModelDesktops](o, ctx, "magpie-remote:list")
}

func (o *Owner) UseModelDesktop(ctx context.Context, peer ModelDesktop, on bool) error {
	channel, args := "magpie-remote:disconnect", []any{peer.ID}
	if on {
		channel, args = "magpie-remote:connect", append(args, peer.Name)
	}
	a, err := ownerAnswer[AccountFlowAnswer](o, ctx, channel, args...)
	if err != nil {
		return err
	}
	return a.Err("That did not go through. Try again.")
}

func (o *Owner) OpenMagpiePage(ctx context.Context, offered []string) (*MagpiePage, error) {
	return ownerAnswer[MagpiePage](o, ctx, "magpie-web:open", offered)
}

func (o *Owner) CloudModels(ctx context.Context) (*CloudModels, error) {
	status, err := ownerAnswer[CloudModels](o, ctx, "cloud:models-status")
	if err == nil && status != nil && status.On != nil && *status.On {
		status.Usage, _ = ownerAnswer[CloudModelUsage](o, ctx, "cloud:models-usage")
	}
	return status, err
}

func (o *Owner) SetCloudModels(ctx context.Context, on bool) error {
	channel := "cloud:models-disable"
	if on {
		channel = "cloud:models-enable"
	}
	a, err := ownerAnswer[AccountFlowAnswer](o, ctx, channel)
	if err != nil {
		return err
	}
	return a.Err("This window cannot change Cookrew Cloud.")
}

// DeviceAccount is the account entry used by the device guide. Sign-in stays in
// main's browser flow, so the guide never holds account credentials for it.
type DeviceAccount interface {
	DeviceBrowserSignIn(context.Context) error
	DeviceJoinCode(context.Context, string) (string, error)
}

func (o *Owner) DeviceBrowserSignIn(ctx context.Context) error {
	a, err := ownerAnswer[AccountFlowAnswer](o, ctx, "account:browserSignIn", "sign-in", "")
	if err != nil {
		return err
	}
	return a.Err("Could not sign in. Try again.")
}

func (o *Owner) DeviceJoinCode(ctx context.Context, password string) (string, error) {
	a, err := ownerAnswer[AccountFlowAnswer](o, ctx, "account:joinCode", password)
	if err != nil {
		return "", err
	}
	if err = a.Err("Could not add a computer. Try again."); err != nil {
		return "", err
	}
	return a.Value.Code, nil
}
