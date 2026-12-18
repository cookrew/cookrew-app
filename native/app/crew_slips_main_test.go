package app

import (
	"os"
	"testing"
)

func TestMain(m *testing.M) {
	// The renderer's references draw the old bar (‹ · stops · groups · face); dock_merged_test.go turns the merged dock on.
	dockMergedOn = false
	// The renderer's references draw the earlier look; sorbet_test.go's sorbetOn turns the flat one on.
	sorbetLook = false
	// The renderer's references hold the card's face at 0.62; the app draws it at 0.45 (card.go).
	cardFaceK = 0.62
	// And the full view's face at the renderer's 46 (desk) and 34 (phone); the app draws 32 and 26 (owner 12-10).
	deskFullGeo.face, deskFullGeo.faceY, deskFullGeo.whoX = 46, 11, 73
	phoneFullGeo.face, phoneFullGeo.faceY, phoneFullGeo.whoX = 34, 9, 54
	os.Exit(m.Run())
}
