//go:build android

package main

import (
	"context"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/phonelive"
	"github.com/egoist/mygo"
)

// phoneLive is Android's service and notifications (phonelive), as app/phone_live.go asks for them.
type phoneLive struct{ notes *mobileNotes }

func newPhoneLive(notes *mobileNotes) app.PhoneLive { return phoneLive{notes} }

func (p phoneLive) Showing(ctx context.Context) bool {
	s, err := phonelive.Read(ctx)
	if err != nil || s.Showing {
		return true
	}
	// Started by the service, with nothing on the screen: no activity ends for the notes to hear of.
	p.notes.front.Store(false)
	return false
}

func (phoneLive) Start(ctx context.Context) error { return phonelive.Start(ctx) }
func (phoneLive) Stop(ctx context.Context) error  { return phonelive.Stop(ctx) }
func (phoneLive) Post(ctx context.Context, n app.LiveNote, again bool) error {
	return phonelive.Post(ctx, n, again)
}
func (phoneLive) Take(ctx context.Context, keys []string) error { return phonelive.Take(ctx, keys) }
func (phoneLive) TakeAll(ctx context.Context) error             { return phonelive.TakeAll(ctx) }
func (phoneLive) AskUnrestricted(ctx context.Context) error {
	return phonelive.AskUnrestricted(ctx)
}
func (phoneLive) Metered() bool             { return mygo.Network.Status().Metered }
func (phoneLive) OnBeat(fn func(anew bool)) { phonelive.OnBeat(fn) }
