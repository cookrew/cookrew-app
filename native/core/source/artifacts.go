package source

import (
	"context"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// Artifacts is the console's own look at an artifact and at the machine's
// shared folders (remote-api.ts · artifactView, filesRoots, filesList,
// filesRaw): the answer as it came, headers and all, for the sheet to read
// (app/artifact_decode.go). The desktop shows its artifacts in place.
type Artifacts interface {
	ArtifactView(ctx context.Context, id string) (*api.Answer, error)
	FilesRoots(ctx context.Context) (*api.Answer, error)
	FilesList(ctx context.Context, root, path string) (*api.Answer, error)
	FilesRaw(ctx context.Context, root, path string) (*api.Answer, error)
}

func (r *Remote) seatedFetch(ctx context.Context, path string) (*api.Answer, error) {
	r.mu.Lock()
	path = seated(path, r.seat)
	r.mu.Unlock()
	return r.API.Fetch(ctx, path)
}

func (r *Remote) ArtifactView(ctx context.Context, id string) (*api.Answer, error) {
	return r.seatedFetch(ctx, "/api/artifact/"+url.PathEscape(id))
}
func (r *Remote) FilesRoots(ctx context.Context) (*api.Answer, error) {
	return r.seatedFetch(ctx, "/api/files/roots")
}

// filesQuery is URLSearchParams({root, path}): root first, then path.
func filesQuery(root, path string) string {
	return "root=" + url.QueryEscape(root) + "&path=" + url.QueryEscape(path)
}
func (r *Remote) FilesList(ctx context.Context, root, path string) (*api.Answer, error) {
	return r.seatedFetch(ctx, "/api/files/list?"+filesQuery(root, path))
}
func (r *Remote) FilesRaw(ctx context.Context, root, path string) (*api.Answer, error) {
	return r.seatedFetch(ctx, "/api/files/raw?"+filesQuery(root, path))
}
