package source

import (
	"context"
	"errors"
	"net/http"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// SkinPicker picks the account's skin (skins/skin-sync.ts · chooseSkin; the
// Mac keeps it, main/skin-store.ts). held is the skin the Mac holds after the
// pick, "" when it refused (a read-only token, not a skin): the page goes
// back to the one it wore. Every window and phone hears the change as a
// SkinChanged.
type SkinPicker interface {
	PickSkin(ctx context.Context, skin string) (held string, err error)
}

// PickSkin is POST /api/skin {skin}: {skin} back. A refusal (not a skin: 400; a token that
// may not write: 401, 403) is held "", as the interface says it, and no error: the page goes
// back to the skin it wore.
func (r *Remote) PickSkin(ctx context.Context, skin string) (string, error) {
	var out struct{ Skin string }
	err := r.API.Do(ctx, http.MethodPost, "/api/skin", map[string]string{"skin": skin}, &out)
	var refused *api.HTTPError
	if errors.As(err, &refused) && (refused.Status == http.StatusBadRequest || refused.Status == http.StatusUnauthorized || refused.Status == http.StatusForbidden) {
		return "", nil
	}
	return out.Skin, err
}
