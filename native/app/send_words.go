package app

import (
	"context"
	"errors"
	"net/url"
)

// noAnswerInTime: the words went out and nothing came back before the limit. They may be there.
const noAnswerInTime = "No answer in time. It may have arrived: look before you try again."

// notSent says why words typed to an agent did not go.
func notSent(err error) string { return refusedWith("Not sent: ", err) }

// refusedWith is head and the reason, for a person: never the address that was asked.
func refusedWith(head string, err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return noAnswerInTime
	}
	var asked *url.Error
	if errors.As(err, &asked) {
		return head + asked.Err.Error()
	}
	return head + err.Error()
}
