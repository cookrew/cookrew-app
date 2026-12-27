package api

import (
	"encoding/json"
	"errors"
	"io"
)

// answerMax is the most that is read of a machine's JSON answer. The longest there is holds a local page's
// 20 MB in base64 (loopback-forward.ts · LOOPBACK_BODY_MAX): 26.7 MB. The machine may be somebody else's.
const answerMax = 32 << 20

// unreadMax is how much of an answer nobody reads is taken, so that its connection can be used again.
const unreadMax = 64 << 10

var errAnswerTooLong = errors.New("the machine's answer is too long")

// decodeAnswer decodes body's JSON into out, read no further than answerMax.
func decodeAnswer(body io.Reader, out any) error {
	return json.NewDecoder(&boundedAnswer{body, answerMax}).Decode(out)
}

// boundedAnswer fails past left bytes, where an io.LimitReader would end as if the answer had been cut.
type boundedAnswer struct {
	r    io.Reader
	left int64
}

func (b *boundedAnswer) Read(p []byte) (int, error) {
	if int64(len(p)) > b.left+1 {
		p = p[:b.left+1]
	}
	n, err := b.r.Read(p)
	if b.left -= int64(n); b.left < 0 {
		b.left = 0
		return 0, errAnswerTooLong
	}
	return n, err
}
