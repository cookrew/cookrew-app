package source

import (
	"context"
	"encoding/json"
)

// PairingHandout is shared/account-v2.ts · PairingHandout: the address a phone scans.
type PairingHandout struct {
	URL         string `json:"url"`
	Via         string `json:"via"` // console direct
	DesktopName string `json:"desktopName"`
	DeviceID    string `json:"deviceId,omitempty"`
}

// Pairing reads this machine's pairing address (account:pairingUrl), nil when there is none yet.
type Pairing interface {
	PairingURL(context.Context) (*PairingHandout, error)
}

func (o *Owner) PairingURL(ctx context.Context) (*PairingHandout, error) {
	raw, err := o.invoke(ctx, "account:pairingUrl")
	if err != nil || string(raw) == "null" {
		return nil, err
	}
	var h PairingHandout
	return &h, json.Unmarshal(raw, &h)
}

// The console is the phone's side: it has no address of its own to hand out.
func (r *Remote) PairingURL(context.Context) (*PairingHandout, error) { return nil, nil }
