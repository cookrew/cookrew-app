package app

import "github.com/cookrew/cookrew-app/native/core/source"

// parityDeskSource is the reference page's bridge as far as drawing asks: it
// has the screen picker (demo-api.ts · useSources), so the view's toolbar
// carries its remote desktop button (ViewTools.tsx · canShareScreen). Nothing
// is called on it: a render only asks what the source is.
type parityDeskSource struct {
	source.Source
	source.UseDesk
}
