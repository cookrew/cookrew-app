// Package phonelive keeps an Android app running out of sight and shows its notifications: a
// foreground service (Android's own type for messages that go on from another device), started again
// after a restart of the phone and an update of the app, and an alarm for a phone that sleeps. It is
// a MyGo plugin (mygo-plugin.json) with its own Kotlin. On an iPhone, which suspends every app out
// of sight, and off a phone nothing here is available.
package phonelive

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/egoist/mygo"
)

const pluginID = "phonelive"

// State is the app as the phone has it now.
type State struct {
	// Showing: it is on the screen.
	Showing bool `json:"showing"`
	// Unrestricted: the person has let it run without the battery's limits.
	Unrestricted bool `json:"unrestricted"`
}

// Read answers the phone's state.
func Read(ctx context.Context) (State, error) {
	var s State
	err := call(ctx, "state", nil, &s)
	return s, err
}

// Start keeps the app running out of sight, from now on; Stop lets it go.
func Start(ctx context.Context) error { return call(ctx, "start", nil, nil) }
func Stop(ctx context.Context) error  { return call(ctx, "stop", nil, nil) }

// Post shows a notification (an object with key, id, title, text, place, artifact, at) in place of a
// standing one of its key. Again puts back one that was shown before, without a sound, unless it stands.
func Post(ctx context.Context, note any, again bool) error {
	raw, err := json.Marshal(note)
	if err != nil {
		return err
	}
	return call(ctx, "post", map[string]any{"note": json.RawMessage(raw), "again": again}, nil)
}

// Take takes down the notifications of these keys, TakeAll every one.
func Take(ctx context.Context, keys []string) error {
	return call(ctx, "take", map[string]any{"keys": keys}, nil)
}
func TakeAll(ctx context.Context) error { return call(ctx, "takeAll", nil, nil) }

// AskUnrestricted has Android ask the person to let the app run without the battery's limits, unless
// they already do.
func AskUnrestricted(ctx context.Context) error { return call(ctx, "unrestricted", nil, nil) }

// OnBeat calls fn on the main thread as the phone wakes the app: its alarm, or a changed network (anew).
func OnBeat(fn func(anew bool)) (off func()) {
	return mygo.Native(pluginID).On("beat", func(data []byte) {
		var anew bool
		_ = json.Unmarshal(data, &anew)
		fn(anew)
	})
}

func call(ctx context.Context, method string, args, reply any) error {
	p := mygo.Native(pluginID)
	if !p.Available() {
		return errors.ErrUnsupported
	}
	return p.Call(ctx, method, args, reply)
}
