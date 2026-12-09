package app

import (
	"os"
	"testing"
)

// The package's tests of the old crew (a face's press opens its card, faces dragged into
// slots, the agent light) run with the slips off; crew_slips_test.go turns them on per store.
func TestMain(m *testing.M) {
	crewSlipsOn = false
	// The renderer's references hold the card's face at 0.62; the app draws it at 0.45 (card.go).
	cardFaceK = 0.62
	os.Exit(m.Run())
}
