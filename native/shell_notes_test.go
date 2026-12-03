//go:build !js

package main

import (
	"errors"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/shell"
)

// A stand-in for *mygo.Notification that keeps its own click listeners, as MyGo does.
type fakeShown struct {
	clicks  []func()
	showErr error
	closed  int
}

func (f *fakeShown) Show() error { return f.showErr }
func (f *fakeShown) Close()      { f.closed++ }
func (f *fakeShown) OnClick(fn func()) func() {
	f.clicks = append(f.clicks, fn)
	return func() {}
}

// mygoClick is a click as MyGo delivers it (modules.go · notificationClicked): the
// notification's own OnClick listeners, then App.OnNotificationClick, which is
// this app's notificationClicked.
func mygoClick(n *nShell, f *fakeShown, id string) {
	for _, fn := range f.clicks {
		fn()
	}
	n.notificationClicked(id)
}

func readyShell(t *testing.T) (*nShell, map[string]*fakeShown) {
	t.Helper()
	made := map[string]*fakeShown{}
	old := newShownNote
	newShownNote = func(note shell.Note) shownNote {
		f := &fakeShown{}
		made[note.ID] = f
		return f
	}
	t.Cleanup(func() { newShownNote = old })
	return &nShell{ready: true}, made
}

// ONE CLICK, ONE CLICK. Every click used to reach the daemon twice — through the
// notification's own listener and through App.OnNotificationClick — so main ran
// its notification's click (focus, open the card) twice. Unseen until 0.7.4: the
// shipped daemon showed no notifications at all (daemon.Launch · nativeShellEnv).
func TestANotificationsClickReachesTheDaemonOnce(t *testing.T) {
	n, made := readyShell(t)
	clicks := map[string]int{}
	for _, id := range []string{"cookrewd-1-1", "cookrewd-1-2"} {
		n.Notify(shell.Note{ID: id, Title: "Planner needs you", Body: "中文 ✓"}, func() { clicks[id]++ }, func(string) { t.Errorf("%s failed", id) })
	}
	mygoClick(n, made["cookrewd-1-1"], "cookrewd-1-1")
	if clicks["cookrewd-1-1"] != 1 || clicks["cookrewd-1-2"] != 0 {
		t.Fatalf("one click on the first reached the daemon as %v", clicks)
	}
	// Clicked is answered: a second click (the notification center's copy) is not
	// the daemon's, and closing it later closes nothing.
	mygoClick(n, made["cookrewd-1-1"], "cookrewd-1-1")
	n.CloseNotification("cookrewd-1-1")
	if clicks["cookrewd-1-1"] != 1 || made["cookrewd-1-1"].closed != 0 {
		t.Fatalf("after the click: clicks %v, closed %d", clicks, made["cookrewd-1-1"].closed)
	}
	// The other is still shown, and closes once.
	n.CloseNotification("cookrewd-1-2")
	n.CloseNotification("cookrewd-1-2")
	if made["cookrewd-1-2"].closed != 1 {
		t.Fatalf("closed %d times", made["cookrewd-1-2"].closed)
	}
}

// A notification the system refused says so, and is not kept.
func TestARefusedNotificationIsSaid(t *testing.T) {
	n, made := readyShell(t)
	old := newShownNote
	newShownNote = func(note shell.Note) shownNote {
		f, _ := old(note).(*fakeShown)
		f.showErr = errors.New("notifications are off for Cookrew")
		return f
	}
	why := ""
	n.Notify(shell.Note{ID: "cookrewd-1-3"}, func() { t.Error("clicked") }, func(w string) { why = w })
	if why != "notifications are off for Cookrew" {
		t.Fatalf("failed with %q", why)
	}
	n.CloseNotification("cookrewd-1-3")
	if made["cookrewd-1-3"].closed != 0 {
		t.Fatal("a refused notification was kept, and closed")
	}
}
