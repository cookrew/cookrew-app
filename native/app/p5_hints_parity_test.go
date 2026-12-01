package app

import (
	"image"
	"testing"
)

// The two hint cards after the first turns (FirstRunHints.tsx · HintCard)
// against the renderer, mounted in .cr-app as App mounts them
// (parity/ref-p5-shots.mjs · hint-phone, hint-second).
func TestP5HintsParity(t *testing.T) {
	for _, kind := range []string{"phone", "second"} {
		t.Run(kind, func(t *testing.T) {
			s, settle := p5Store(t)
			s.stop = StopWorkspaces
			s.first = &firstRun{stage: "closed"}
			s.hints = &firstHints{shown: kind, asked: true}
			settle()
			// The card (824–1164 across, its foot 88 above the window's) and its shadow.
			p5Shot(t, "hint-"+kind, s, 1180, 760, image.Rect(804, 480, 1180, 700), 4.5, 0.06)
		})
	}
}
