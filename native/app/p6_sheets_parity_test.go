package app

import (
	"image"
	"testing"
)

// P6's sheets (artifact/ArtifactSheet.tsx, artifact/FilesSheet.tsx) against
// parity/ref/p6-art-*.png and p6-files-*.png, from native/parity/ref-p6b.mjs.
//
//	go test ./app -run P6SheetsParity -v
func TestP6SheetsParity(t *testing.T) {
	desk := image.Rect(110, 16, 1070, 744) // the panel: min(960) × min(900), 16 in
	file := artifactPayload{Kind: "file", Name: "build-log.zip", Mime: "application/zip"}
	sheet := func(a *artifactSheet) func(s *Store) {
		return func(s *Store) { s.teams.artifact = a }
	}
	for _, tc := range []struct {
		name  string
		phone bool
		open  func(s *Store)
	}{
		{"art-loading", false, sheet(&artifactSheet{title: "build-log.zip", phase: "loading"})},
		{"art-save", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file})},
		{"art-saved", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file, saved: true})},
		{"art-link", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready",
			payload: artifactPayload{Kind: "link", Name: "build-log.zip", URL: "https://notes.example/release-notes.html"}})},
		{"art-back", false, sheet(&artifactSheet{title: "build-log.zip", phase: "failed", why: fetchFailed, back: func() {}})},
		{"art-save-phone", true, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopAgents)
			tc.open(s)
			w, h, crop := 1180, 760, desk
			if tc.phone {
				w, h, crop = 390, 844, image.Rect(0, 0, 390, 844)
			}
			p6Draw(t, s, settle, tc.name, w, h, crop, 4.5, 0.06)
		})
	}
}
