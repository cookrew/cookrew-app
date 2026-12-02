package source

import (
	"context"
	"net/http"
)

// SkinPicker picks the account's skin (skins/skin-sync.ts · chooseSkin; the
// Mac keeps it, main/skin-store.ts). held is the skin the Mac holds after the
// pick, "" when it refused (a read-only token, not a skin): the page goes
// back to the one it wore. Every window and phone hears the change as a
// SkinChanged.
type SkinPicker interface {
	PickSkin(ctx context.Context, skin string) (held string, err error)
}

// PickSkin is the desktop's skin:set: the skin held, or null when refused.
func (o *Owner) PickSkin(ctx context.Context, skin string) (string, error) {
	v, err := o.Link.Invoke(ctx, "skin:set", skin)
	held, _ := v.(string)
	return held, err
}

// PickSkin is the phone's POST /api/skin {skin}: {skin} back, 400 when it is not one.
func (r *Remote) PickSkin(ctx context.Context, skin string) (string, error) {
	var out struct{ Skin string }
	err := r.API.Do(ctx, http.MethodPost, "/api/skin", map[string]string{"skin": skin}, &out)
	return out.Skin, err
}
