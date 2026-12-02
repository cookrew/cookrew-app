//go:build !js

package main

// p1ShownNotes is the notifications the app has shown and not yet taken back,
// by the daemon's id (P1): what CloseNotification closes. A notification is
// forgotten when it is clicked, refused, or closed. Its holder locks it.
type p1ShownNotes map[string]interface{ Close() }

func (m *p1ShownNotes) keep(id string, n interface{ Close() }) {
	if *m == nil {
		*m = p1ShownNotes{}
	}
	(*m)[id] = n
}

func (m *p1ShownNotes) forget(id string) { delete(*m, id) }

// close takes the notification back (out of Notification Center), once.
func (m *p1ShownNotes) close(id string) {
	if n := (*m)[id]; n != nil {
		delete(*m, id)
		n.Close()
	}
}
