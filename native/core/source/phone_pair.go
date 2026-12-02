package source

import (
	"context"
	"encoding/json"
)

// PhonePair is a phone paired with the account's code, shown in the New
// device dialog (PairCodePane.tsx): mint it under the password, see the phone
// that claimed it and its six words, keep it or drop it, and remove a stranger
// that joined with the code (phone-pair:*). The owner's Mac only.
type PhonePair interface {
	PhonePairInvite(ctx context.Context, current string) (json.RawMessage, error)
	PhonePairWaiting(ctx context.Context) (json.RawMessage, error)
	PhonePairAnswer(ctx context.Context, deviceID string, same bool) (json.RawMessage, error)
	PhonePairClear(ctx context.Context) (json.RawMessage, error)
	PhonePairRemove(ctx context.Context, deviceID, current string) (json.RawMessage, error)
}

func (o *Owner) PhonePairInvite(ctx context.Context, current string) (json.RawMessage, error) {
	return o.invoke(ctx, "phone-pair:invite", current)
}

func (o *Owner) PhonePairWaiting(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "phone-pair:waiting")
}

func (o *Owner) PhonePairAnswer(ctx context.Context, deviceID string, same bool) (json.RawMessage, error) {
	return o.invoke(ctx, "phone-pair:answer", deviceID, same)
}

func (o *Owner) PhonePairClear(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "phone-pair:clear")
}

func (o *Owner) PhonePairRemove(ctx context.Context, deviceID, current string) (json.RawMessage, error) {
	return o.invoke(ctx, "phone-pair:remove", deviceID, current)
}
