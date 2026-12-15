package app

import (
	"os"
	"testing"
)

// The package's tests of the old crew (a face's press opens its card, faces dragged into
// slots, the agent light) run with the slips off; crew_slips_test.go turns them on per store.
func TestMain(m *testing.M) {
	crewSlipsOn = false
	// The renderer's references draw the old bar (‹ · stops · groups · face); dock_merged_test.go turns the merged dock on.
	dockMergedOn = false
	// The renderer's references hold the card's face at 0.62; the app draws it at 0.45 (card.go).
	cardFaceK = 0.62
	// And the full view's face at the renderer's 46 (desk) and 34 (phone); the app draws 32 and 26 (owner 12-10).
	deskFullGeo.face, deskFullGeo.faceY, deskFullGeo.whoX = 46, 11, 73
	phoneFullGeo.face, phoneFullGeo.faceY, phoneFullGeo.whoX = 34, 9, 54
	os.Exit(m.Run())
}
