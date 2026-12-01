package api

import (
	"context"
	"io"
	"net/http"
	"strings"
)

// Answer is a whole response: status, headers and body, as a read that must
// look at more than the JSON (an artifact's bytes and the headers naming them).
type Answer struct {
	Status int
	Header http.Header
	Body   []byte
}

// Fetch GETs path and answers whatever came back, a refusal included.
func (c *Client) Fetch(ctx context.Context, path string) (*Answer, error) {
	req, err := c.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	return &Answer{Status: res.StatusCode, Header: res.Header, Body: body}, nil
}

// Err is the answer as Do would have refused it, or nil for a 2xx.
func (a *Answer) Err() error {
	if a.Status/100 == 2 {
		return nil
	}
	body := string(a.Body)
	if len(body) > 4096 {
		body = body[:4096]
	}
	return &HTTPError{Status: a.Status, Body: strings.TrimSpace(body)}
}
