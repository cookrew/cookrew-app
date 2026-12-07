package source

import (
	"context"
	"encoding/json"
	"errors"
)

// CardCookie is one cookie of a browser card, as the daemon's vault keeps it
// (card-cookie-shape.ts · VaultCookie): a domain with a leading dot is a
// domain cookie, one without is host-only; Expires is seconds since the
// epoch, zero for a session cookie.
type CardCookie struct {
	Name     string  `json:"name"`
	Value    string  `json:"value"`
	Domain   string  `json:"domain"`
	Path     string  `json:"path"`
	Expires  float64 `json:"expires,omitempty"`
	HTTPOnly bool    `json:"httpOnly"`
	Secure   bool    `json:"secure"`
	SameSite string  `json:"sameSite,omitempty"` // Strict, Lax or None
}

// CardCookies carries a card's logins between its Chrome (the daemon's) and
// the desktop's own web view of it (native-card-cookies.ts). Only the owner's
// app has it: the cookies never go to a phone or a console.
type CardCookies interface {
	// CardCookies is what the card's Chrome holds now (its vault while it is not running).
	CardCookies(ctx context.Context, browserID string) ([]CardCookie, error)
	// SaveCardCookies hands the card's Chrome (or its vault) cookies the web view set.
	SaveCardCookies(ctx context.Context, browserID string, cookies []CardCookie) error
}

func (o *Owner) CardCookies(ctx context.Context, id string) ([]CardCookie, error) {
	data, err := o.Link.Invoke(ctx, "browser:native-cookies", id)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	var answer struct {
		Cookies []CardCookie `json:"cookies"`
		Reason  string       `json:"reason"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil {
		return nil, err
	}
	if answer.Reason != "" {
		return nil, errors.New(answer.Reason)
	}
	return answer.Cookies, nil
}

func (o *Owner) SaveCardCookies(ctx context.Context, id string, cookies []CardCookie) error {
	if cookies == nil {
		cookies = []CardCookie{}
	}
	data, err := o.Link.Invoke(ctx, "browser:native-cookies-save", id, cookies)
	if err != nil {
		return err
	}
	if m, ok := data.(map[string]any); ok {
		if reason, ok := m["reason"].(string); ok && reason != "" {
			return errors.New(reason)
		}
	}
	return nil
}
