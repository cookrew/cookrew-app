package app

import "testing"

// THE PHONE APP NAMES ITS CONSOLE (12-09, S24): a Mac's pairing answer hands the code
// to https://console.cookrew.dev/d/<id>#code=…, and the pair page opens it only for the
// console it is. A native window has no page origin, so without its own every pairing
// ended "The computer's answer could not be opened here".
func TestPairOriginInTheApp(t *testing.T) {
	a := &ConsoleApp{ConsoleOrigin: "https://console.cookrew.dev"}
	h := &p5PairHandoff{URL: "https://console.cookrew.dev/d/" + flowMac + "#code=abc", Machine: flowMac}
	if got := p5PairHandoffAddress(h, a.pairOrigin()); got == "" {
		t.Fatalf("the app could not open a pairing answer for its own console")
	}
	if got := p5PairHandoffAddress(h, (&ConsoleApp{}).pairOrigin()); got != "" {
		t.Fatalf("a window with no origin opened %q", got)
	}
}
