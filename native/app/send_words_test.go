package app

import (
	"context"
	"errors"
	"net/url"
	"testing"
)

// 2026-12-26, a phone on a slow line: "Not sent: Post "https://…/raw": context deadline exceeded".
func TestASendWithNoAnswerIsSaidInWords(t *testing.T) {
	post := func(err error) error {
		return &url.Error{Op: "Post", URL: "https://relay.example/api/m/x/raw", Err: err}
	}
	s := &Store{}
	for _, c := range []struct {
		got, want string
	}{
		{notSent(post(context.DeadlineExceeded)), noAnswerInTime},
		{s.looseRefusal("Not sent: ", post(context.DeadlineExceeded)), noAnswerInTime},
		{notSent(post(errors.New("connection refused"))), "Not sent: connection refused"},
		{notSent(errors.New("no such agent")), "Not sent: no such agent"},
	} {
		if c.got != c.want {
			t.Errorf("said %q, want %q", c.got, c.want)
		}
	}
}
