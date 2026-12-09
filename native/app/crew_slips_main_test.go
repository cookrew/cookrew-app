package app

import (
	"os"
	"testing"
)

// The package's tests of the old crew (a face's press opens its card, faces dragged into
// slots, the agent light) run with the slips off; crew_slips_test.go turns them on per store.
func TestMain(m *testing.M) {
	crewSlipsOn = false
	os.Exit(m.Run())
}
