package app

import "net/url"

// A LINK IN WORDS FROM ANOTHER MACHINE. A reply, a note or a document may link to its
// machine's own loopback ("the server is at http://localhost:3000"). On a phone, in the
// console and in a machine entered in a window, that address opened as written is THIS
// device's port: the fault a card's Open in your browser was cured of
// (open_external_plan.go). So where the frame shows another machine (Ink.far, set in
// viewSized) such a link is that plan's: opened by name where this device reaches the
// machine, and where there is no way to it the words stand and there is nothing to press.
// Every other link opens as written, and so does this one at the machine's own window.

// farLink is what a link to href is where the frame's ink is k. far: it names the shown
// machine's own loopback, so it is never opened as written. press is the plan's way to
// that port from here, nil when there is none.
func (k Ink) farLink(href string) (far bool, press func()) {
	s := k.far
	if s == nil {
		return false, nil
	}
	u, err := url.Parse(href)
	if err != nil || !loopbackName(u.Hostname()) {
		return false, nil
	}
	if s.externalPlanFor(nil, href).act != extForward {
		return true, nil
	}
	// The plan is made again at the press: a miss since this frame leaves nothing to open.
	return true, func() { s.runExternal(s.externalPlanFor(nil, href), nil) }
}
