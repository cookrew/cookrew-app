package api

import (
	"context"
	"io"
	"strings"
)

// Raw sends body as it is (an attachment's bytes, a recording) under its own
// content type, and answers the response's body as it came, with its type.
func (c *Client) Raw(ctx context.Context, method, path, contentType string, body io.Reader) ([]byte, string, error) {
	req, err := c.request(ctx, method, path, nil)
	if err != nil {
		return nil, "", err
	}
	if body != nil {
		req.Body = io.NopCloser(body)
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return nil, "", &HTTPError{Status: res.StatusCode, Body: strings.TrimSpace(string(b)), Plain: c.PlainRefusals}
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	return b, res.Header.Get("Content-Type"), err
}
