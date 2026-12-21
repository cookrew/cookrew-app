package source

import "testing"

// A list that could not be read says why; an older main (no desktopsKnown) reads as read.
func TestModelDesktopsUnread(t *testing.T) {
	no, yes, why := false, true, "Your sign-in here has expired. Sign in again to see your other computers."
	cases := []struct {
		name string
		list *ModelDesktops
		want string
	}{
		{"nil", nil, ""},
		{"older main", &ModelDesktops{}, ""},
		{"read", &ModelDesktops{DesktopsKnown: &yes}, ""},
		{"unread with a reason", &ModelDesktops{DesktopsKnown: &no, DesktopsWhy: &why}, why},
		{"unread without one", &ModelDesktops{DesktopsKnown: &no}, "Your account’s computers could not be read. Try again."},
	}
	for _, c := range cases {
		if got := c.list.Unread(); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
