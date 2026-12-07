package source

import "context"

// NativeRunAsked carries one browser:native-run (native-page-driver.ts): the
// daemon asks the desktop to do an agent's step in its own web view of a card,
// {id, card, op: eval | click | capture, expr, x, y}. Only the owner's app
// hears it.
const NativeRunAsked Kind = "native-run"

// NativeDriver is the desktop's side of an agent acting in its web views:
// which cards they hold, and what a run came to. Only the owner's app has it.
type NativeDriver interface {
	// NativeHeld says the cards whose web view is loaded now, all of them,
	// each as {card, url}: the card's address the view is on.
	NativeHeld(ctx context.Context, holds any) error
	// NativeResult answers one run: its value, or why it failed.
	NativeResult(ctx context.Context, id string, value any, failure string) error
}

func (o *Owner) NativeHeld(ctx context.Context, holds any) error {
	_, err := o.Link.Invoke(ctx, "browser:native-held", holds)
	return err
}

func (o *Owner) NativeResult(ctx context.Context, id string, value any, failure string) error {
	answer := map[string]any{"id": id, "ok": failure == ""}
	if failure == "" {
		answer["value"] = value
	} else {
		answer["error"] = failure
	}
	_, err := o.Link.Invoke(ctx, "browser:native-result", answer)
	return err
}
