package console

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// RTCDirect is DirectDial over WebRTC (core/rtcplane): the knock, the Mac's
// answer checked against its device key (rtcplane · VerifyBind: the machine's
// id is that key's hash, so the relay cannot answer in its place), and the data
// channel that carries the session. A public machine's knock is the STUN stage
// (this end's public address by the node's STUN server), and when that is
// answered and never opens, the TURN stage once.
func RTCDirect(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
	return rtcDirect(ctx, machine, public, knock, rtcplane.Options{}, rtcplane.Dial)
}

// rtcDial is rtcplane.Dial, or a test's stand-in.
type rtcDial func(context.Context, rtcplane.Options) (*rtcplane.Bridge, error)

// rtcDirect is RTCDirect with the link's options given (a test's Mac on this same machine) and the dial.
func rtcDirect(ctx context.Context, machine string, public bool, knock DirectKnock, opts rtcplane.Options, dial rtcDial) (DirectLine, error) {
	opts.Machine = machine
	opts.Knock = func(ctx context.Context, offer rtcplane.OfferBody) (rtcplane.Answer, error) {
		status, raw, err := knock(ctx, offer.JSON())
		if err != nil {
			return rtcplane.Answer{}, err
		}
		if status != http.StatusOK {
			return rtcplane.Answer{}, fmt.Errorf("console: the machine answered the knock with %d", status)
		}
		answer, ok := rtcplane.ReadAnswer(raw)
		if !ok {
			return rtcplane.Answer{}, errors.New("console: the machine's answer to the knock could not be read")
		}
		return answer, nil
	}
	if public {
		opts.Stun, opts.ICEServers = true, []string{rtcNodeSTUN}
	}
	bridge, err := dial(ctx, opts)
	if err != nil && public && errors.Is(err, rtcplane.ErrNeverOpened) && ctx.Err() == nil {
		opts.Stun, opts.Turn = false, true
		bridge, err = dial(ctx, opts)
	}
	if err != nil {
		return nil, err
	}
	return bridge, nil
}
