package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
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
// a web view of it: the desktop's own (native-card-cookies.ts), or the owner's
// phone's (card-signin.ts, over the Mac's owner-only routes). A console in a
// browser has no web view to give them to.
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

// A CARD'S REAL PAGE ON THE OWNER'S PHONE (card-signin.ts): the phone's web
// view of a card of the Mac in scope takes that one site's cookies from the
// Mac, and hands back what the site holds after. The Mac answers its owner's
// own devices only, and never on the plain relay line (mobile-api.ts): a
// console or a stranger is refused there, not here.

func cardSigninPath(id string) string {
	return "/api/browser/" + url.PathEscape(id) + "/signin"
}

func (r *Remote) CardCookies(ctx context.Context, id string) ([]CardCookie, error) {
	var answer struct {
		Cookies []CardCookie `json:"cookies"`
		Reason  string       `json:"reason"`
	}
	if err := r.API.Get(ctx, cardSigninPath(id), &answer); err != nil {
		return nil, err
	}
	if answer.Reason != "" {
		return nil, errors.New(answer.Reason)
	}
	return answer.Cookies, nil
}

func (r *Remote) SaveCardCookies(ctx context.Context, id string, cookies []CardCookie) error {
	if cookies == nil {
		cookies = []CardCookie{}
	}
	var answer struct {
		Reason string `json:"reason"`
	}
	if err := r.API.Do(ctx, http.MethodPost, cardSigninPath(id), map[string]any{"cookies": cookies}, &answer); err != nil {
		return err
	}
	if answer.Reason != "" {
		return errors.New(answer.Reason)
	}
	return nil
}

// PageStorage is a card's page's localStorage, of its own origin: a site that
// keeps its sign-in there (Telegram Web's auth keys) is signed out with the
// cookies alone (card-signin.ts · storage).
type PageStorage struct {
	Origin string      `json:"origin"`
	Items  [][2]string `json:"items"`
}

// CardStorage is a CardCookies that also gives the card's page's
// localStorage, for a web view to start with; nil when the Mac has none.
type CardStorage interface {
	CardStorage(ctx context.Context, browserID string) (*PageStorage, error)
}

// CardStorageSave is a CardCookies that also takes the web view's localStorage
// of the card's origin back into the card's Chrome (card-signin.ts ·
// writeCardSignin, 12-19): a site signed in there on the phone was otherwise
// still signed out in the card the agents drive.
type CardStorageSave interface {
	SaveCardStorage(ctx context.Context, browserID string, storage PageStorage) error
}

// SaveCardStorage hands the desktop web view's localStorage of the card's
// origin to the card's Chrome, the one agents drive (12-20: Telegram signed in
// on the desktop card stayed on its sign-in page for the agents). The desktop
// gives no CardStorage the other way: its web view keeps its own storage, and
// a seed would write the Chrome's older keys over a signed-in page's.
func (o *Owner) SaveCardStorage(ctx context.Context, id string, storage PageStorage) error {
	if storage.Items == nil {
		storage.Items = [][2]string{}
	}
	data, err := o.Link.Invoke(ctx, "browser:native-storage-save", id, storage)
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

func (r *Remote) SaveCardStorage(ctx context.Context, id string, storage PageStorage) error {
	if storage.Items == nil {
		storage.Items = [][2]string{}
	}
	var answer struct {
		Reason string `json:"reason"`
	}
	body := map[string]any{"cookies": []CardCookie{}, "storage": storage}
	if err := r.API.Do(ctx, http.MethodPost, cardSigninPath(id), body, &answer); err != nil {
		return err
	}
	if answer.Reason != "" {
		return errors.New(answer.Reason)
	}
	return nil
}

func (r *Remote) CardStorage(ctx context.Context, id string) (*PageStorage, error) {
	var answer struct {
		Storage *PageStorage `json:"storage"`
		Reason  string       `json:"reason"`
	}
	if err := r.API.Get(ctx, cardSigninPath(id), &answer); err != nil {
		return nil, err
	}
	if answer.Reason != "" {
		return nil, errors.New(answer.Reason)
	}
	return answer.Storage, nil
}
