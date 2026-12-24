package app

import (
	"context"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// parityDeskSource is the reference page's bridge as far as drawing asks: it
// has the screen picker (demo-api.ts · useSources), so the view's toolbar
// carries its remote desktop button (ViewTools.tsx · canShareScreen). A render
// asks what the source is, and a page's card in the chat asks for its picture:
// it has none.
type parityDeskSource struct {
	source.Source
	source.UseDesk
}

// BrowserStill has no picture: the card under a turn draws its plain face (artifact_entry.go).
func (parityDeskSource) BrowserStill(context.Context, string) ([]byte, error) { return nil, nil }
