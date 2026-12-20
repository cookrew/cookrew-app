package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

// Handoffs reads the cards agents handed to the person, and hands one back
// (src/main/browser-handoff.ts): the list is HandoffsChanged's, the outcome
// "done" or "declined".
type Handoffs interface {
	Handoffs(ctx context.Context) (json.RawMessage, error)
	HandBack(ctx context.Context, cardID, outcome string) error
}

func (o *Owner) Handoffs(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "browser:handoffs")
}

func (o *Owner) HandBack(ctx context.Context, cardID, outcome string) error {
	_, err := o.Link.Invoke(ctx, "browser:handback", cardID, outcome)
	return err
}

func (r *Remote) Handoffs(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/browser/handoffs")
}

func (r *Remote) HandBack(ctx context.Context, cardID, outcome string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/browser/"+url.PathEscape(cardID)+"/handback", map[string]any{"outcome": outcome}, nil)
}
