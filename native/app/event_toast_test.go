package app

import "testing"

// A mark the person made (an artifact read by opening it, a reply put off) is a row of the
// machine's log, and no news to the person: it is no toast. Before it had no entry it was one
// for five seconds over the card just opened, its details as they are stored.
func TestAMarkOfThePersonsOwnIsNoToast(t *testing.T) {
	s := &Store{}
	details := `{"what":"item","at":1798189315103}`
	for _, typ := range []string{hitlRead, hitlSnoozed} {
		s.addEventToast(cookrewEvent{Type: typ, EntityName: "Release notes", WorkspaceID: "w", WorkspaceName: "Release", Details: &details}, 1000)
		if len(s.shell.toasts) != 0 {
			t.Fatalf("%s is a toast: %q", typ, toastLine(s.shell.toasts[0]))
		}
	}
	// What happened in the room still is one.
	s.addEventToast(cookrewEvent{Type: "browser.created", EntityName: "Release notes", WorkspaceID: "w", WorkspaceName: "Release"}, 1000)
	if len(s.shell.toasts) != 1 {
		t.Fatalf("a browser made is %d toasts", len(s.shell.toasts))
	}
}
