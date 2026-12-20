package api

import (
	"context"
	"net/http"
)

// Pull GETs path with header and answers the response as it starts, its body
// still to be read: bytes that are written to disk as they come (a file
// artifact), not held whole. The caller closes the body.
func (c *Client) Pull(ctx context.Context, path string, header http.Header) (*http.Response, error) {
	req, err := c.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		if len(v) > 0 {
			req.Header.Set(k, v[0])
		}
	}
	return c.HTTP.Do(req)
}
