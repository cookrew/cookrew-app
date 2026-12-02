package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// AccountFace is the public identity shared by the owner window and its companion.
type AccountFace struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar"`
	Initials    string `json:"initials"`
}

type AccountStatus struct {
	AccountFace
	Locked              bool `json:"locked"`
	SessionExpired      bool `json:"sessionExpired"`
	Passwordless        bool `json:"passwordless"`
	Requests            int  `json:"requests"`
	WorkspacesReachable bool `json:"workspacesReachable"`
	Legacy              *struct {
		Handle string `json:"handle"`
	} `json:"legacy"`
	RegistryMismatch *struct {
		SignedInAt string `json:"signedInAt"`
		PointedAt  string `json:"pointedAt"`
	} `json:"registryMismatch"`
	EnvUsername        string `json:"envUsername"`
	SignInAgainBecause string `json:"signInAgainBecause"`
	// The security card and the lock (M02).
	LockAfterMs          int64                        `json:"lockAfterMs"`
	PasswordPending      bool                         `json:"passwordPending"`
	UnlockBy             string                       `json:"unlockBy"`
	LockWaits            string                       `json:"lockWaits"`
	FromTerminal         bool                         `json:"fromTerminal"`
	TouchID              struct{ Available, On bool } `json:"touchId"`
	RecoveryCodesSavedAt *int64                       `json:"recoveryCodesSavedAt"`
	RecoveryCodesLeft    *int                         `json:"recoveryCodesLeft"`
}

type AccountReader interface {
	AccountStatus(context.Context) (AccountStatus, error)
}

// AccountOwner is only implemented by the owner link. The paired console
// has GET /api/account, which grants access to the public face only.
type AccountOwner interface {
	AccountReader
	AccountCall(context.Context, string, ...any) (json.RawMessage, error)
}

func (o *Owner) AccountCall(ctx context.Context, name string, args ...any) (json.RawMessage, error) {
	return o.invoke(ctx, "account:"+name, args...)
}

func (o *Owner) AccountStatus(ctx context.Context) (AccountStatus, error) {
	var status AccountStatus
	data, err := o.AccountCall(ctx, "status")
	if err == nil {
		err = json.Unmarshal(data, &status)
	}
	return status, err
}

func (r *Remote) AccountStatus(ctx context.Context) (AccountStatus, error) {
	var status AccountStatus
	err := r.API.Get(ctx, "/api/account", &status.AccountFace)
	var wire *api.HTTPError
	if errors.As(err, &wire) && wire.Status == http.StatusNotFound {
		return AccountStatus{}, nil
	}
	return status, err
}
