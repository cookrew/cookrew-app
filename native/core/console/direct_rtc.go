package console

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// RTCDirect is DirectDial over WebRTC (core/rtcplane): the plain knock, the
// Mac's answer checked against its device key (rtcplane · VerifyBind: the
// machine's id is that key's hash, so the relay cannot answer in its place),
// and the data channel that carries the session.
func RTCDirect(ctx context.Context, machine string, knock DirectKnock) (DirectLine, error) {
	return rtcDirect(ctx, machine, knock, rtcplane.Options{})
}

// rtcDirect is RTCDirect with the link's options given (a test's Mac on this same machine).
func rtcDirect(ctx context.Context, machine string, knock DirectKnock, opts rtcplane.Options) (DirectLine, error) {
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
	bridge, err := rtcplane.Dial(ctx, opts)
	if err != nil {
		return nil, err
	}
	return bridge, nil
}
