package app

import (
	"sync"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The page's way back to a live link (m17_page_js.go): the sources of the
// stores running in this process, started over when the page is shown again.
var (
	reviveMu  sync.Mutex
	reviveSrc []source.Reviver
)

// keepRevivable remembers a source whose streams a shown page starts over.
func keepRevivable(src source.Source) {
	r, ok := src.(source.Reviver)
	if !ok {
		return
	}
	reviveMu.Lock()
	defer reviveMu.Unlock()
	for _, held := range reviveSrc {
		if held == r {
			return
		}
	}
	reviveSrc = append(reviveSrc, r)
}

// pageRevive starts every remembered source's streams over.
func pageRevive() {
	reviveMu.Lock()
	held := append([]source.Reviver(nil), reviveSrc...)
	reviveMu.Unlock()
	for _, r := range held {
		r.Revive()
	}
}
