package app

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// A crash folder the sheet can be driven against: what it was asked, in order.
type fakeCrashes struct {
	mu      sync.Mutex
	pending []CrashItem
	mode    string
	canSend bool
	// notRelease: a build the release pipeline did not make (Release() false).
	notRelease bool
	sendErr    error
	sent       []string // "id|words"
	gone       []string
	userMade   int
}

func (f *fakeCrashes) Pending() []CrashItem {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]CrashItem(nil), f.pending...)
}
func (f *fakeCrashes) Preview(id, words string) string { return "PREVIEW " + id + " words=" + words }
func (f *fakeCrashes) Send(_ context.Context, id, words string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.sendErr != nil {
		return f.sendErr
	}
	f.sent = append(f.sent, id+"|"+words)
	f.drop(id)
	return nil
}
func (f *fakeCrashes) drop(id string) {
	for i, p := range f.pending {
		if p.ID == id {
			f.pending = append(f.pending[:i:i], f.pending[i+1:]...)
			return
		}
	}
}
func (f *fakeCrashes) Discard(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gone = append(f.gone, id)
	f.drop(id)
}
func (f *fakeCrashes) NewUserReport() (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.userMade++
	id := strings.Repeat("u", 32)
	f.pending = append(f.pending, CrashItem{ID: id, Kind: "user-report"})
	return id, nil
}
func (f *fakeCrashes) Mode() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode == "" {
		return "ask"
	}
	return f.mode
}
func (f *fakeCrashes) SetMode(m string) { f.mu.Lock(); f.mode = m; f.mu.Unlock() }
func (f *fakeCrashes) CanSend() bool    { return f.canSend }
func (f *fakeCrashes) Release() bool    { return !f.notRelease }
func (f *fakeCrashes) calls() (sent, gone []string, mode string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.sent...), append([]string(nil), f.gone...), f.mode
}

var (
	crashA = strings.Repeat("a", 32)
	crashB = strings.Repeat("b", 32)
)

// Ask: the sheet comes up with the newest report; VIEW REPORT shows what would go;
// the person's words go with it; Always send is kept; SENT says what it is tracked as.
func TestCrashSheetSendsWithWordsAndKeepsAlways(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "daemon-exit"}}, canSend: true}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("the sheet", func() bool { return tt.HasText("Cookrew quit unexpectedly") && tt.HasText(crashBody) })
	if tt.HasText("PREVIEW " + crashA + " words=") {
		t.Fatal("the report was shown before VIEW REPORT")
	}
	click(t, tt, settle, "View report")
	wait("the preview", func() bool { return tt.HasText("PREVIEW " + crashA + " words=") })
	click(t, tt, settle, "Report note")
	tt.Type("opened the wall")
	settle()
	wait("the preview with the words", func() bool { return tt.HasText("PREVIEW " + crashA + " words=opened the wall") })
	click(t, tt, settle, "Always send", "Send report")
	wait("sent", func() bool { return tt.HasText("Sent — tracked as aaaaaaaa. Thank you.") })
	sent, gone, mode := f.calls()
	if len(sent) != 1 || sent[0] != crashA+"|opened the wall" || len(gone) != 0 || mode != "always" {
		t.Fatalf("sent %q gone %q mode %q", sent, gone, mode)
	}
	click(t, tt, settle, "Close")
	if s.crashAsk != nil || tt.HasText("Cookrew quit unexpectedly") {
		t.Fatal("the sheet stayed")
	}
}

// Don't send: forgotten, and the next report is asked; Never ask is kept and nothing more is asked.
func TestCrashSheetDontSendThenNeverAsk(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "go-panic"}, {ID: crashB, Kind: "js-rejection"}}, canSend: true}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("the newest first", func() bool { return tt.HasText("Cookrew ran into a problem") })
	click(t, tt, settle, "Don't send")
	wait("the next", func() bool { return tt.HasText("Cookrew quit unexpectedly") })
	click(t, tt, settle, "Never ask", "Don't send")
	sent, gone, mode := f.calls()
	if len(sent) != 0 || strings.Join(gone, ",") != crashB+","+crashA || mode != "never" {
		t.Fatalf("sent %q gone %q mode %q", sent, gone, mode)
	}
	if s.crashAsk != nil {
		t.Fatal("asked again after Never ask")
	}
	// A new report later (the daemon died): never asked, never sent.
	f.mu.Lock()
	f.pending = []CrashItem{{ID: crashB, Kind: "daemon-exit"}}
	f.mu.Unlock()
	s.update(s.CheckCrashes)
	settle()
	if s.crashAsk != nil {
		t.Fatal("never meant asked")
	}
	if sent, _, _ := f.calls(); len(sent) != 0 {
		t.Fatalf("never meant sent: %q", sent)
	}
}

func TestCrashAlwaysSendsWithoutASheet(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "go-panic"}, {ID: crashB, Kind: "daemon-exit"}}, mode: "always", canSend: true}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("both sent", func() bool { sent, _, _ := f.calls(); return len(sent) == 2 })
	if s.crashAsk != nil || tt.HasText("Cookrew quit unexpectedly") {
		t.Fatal("always still asked")
	}
}

// No report server in this build: said so, and SEND does nothing.
func TestCrashSheetWithoutAServer(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "unclean-exit"}}}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("the hint", func() bool { return tt.HasText(crashNoServer) })
	click(t, tt, settle, "Send report")
	time.Sleep(100 * time.Millisecond)
	settle()
	if sent, _, _ := f.calls(); len(sent) != 0 || s.crashAsk == nil {
		t.Fatalf("sent %q", sent)
	}
}

// A build the release pipeline did not make (a demo copy: crash issue #141):
// says so, not "no report server", and SEND does nothing.
func TestCrashSheetInABuildThatIsNotARelease(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "daemon-exit"}}, notRelease: true}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("the hint", func() bool { return tt.HasText(crashNotRelease) })
	if tt.HasText(crashNoServer) {
		t.Fatal("said there is no server")
	}
	click(t, tt, settle, "Send report")
	time.Sleep(100 * time.Millisecond)
	settle()
	if sent, _, _ := f.calls(); len(sent) != 0 || s.crashAsk == nil {
		t.Fatalf("sent %q", sent)
	}
}

func TestCrashSheetSendFailureKeepsTheReport(t *testing.T) {
	f := &fakeCrashes{pending: []CrashItem{{ID: crashA, Kind: "go-panic"}}, canSend: true, sendErr: errors.New("the report server answered 503")}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	s.update(func() { s.Crashes = f; s.CheckCrashes() })
	settle()
	wait("the sheet", func() bool { return tt.HasText("Cookrew quit unexpectedly") })
	click(t, tt, settle, "Send report")
	wait("the error", func() bool {
		return tt.HasText("Couldn't send: the report server answered 503. The report stays on this computer.")
	})
	if _, gone, _ := f.calls(); len(gone) != 0 || s.crashAsk == nil {
		t.Fatalf("gone %q", gone)
	}
}

// ⋯ → Report a problem…: the same sheet with no crash; SEND waits for words; Cancel forgets the report.
func TestReportAProblemFromTheMenu(t *testing.T) {
	f := &fakeCrashes{canSend: true}
	s, tt, settle, wait := runWatch(t, &watchFake{pending: `[]`, waiting: `[]`})
	click(t, tt, settle, "More")
	if tt.HasText("REPORT A PROBLEM…") {
		t.Fatal("the row is drawn with no crash folder")
	}
	s.update(func() { s.moreOpen = false; s.Crashes = f })
	settle()
	click(t, tt, settle, "More")
	wait("the row", func() bool { return tt.HasText("REPORT A PROBLEM…") })
	click(t, tt, settle, "Report a problem…")
	wait("the sheet", func() bool {
		return tt.HasText("Report a problem") && tt.HasText(crashManualBody) && tt.HasText("What went wrong?")
	})
	if tt.HasText("Always send") {
		t.Fatal("a manual report asks about next time")
	}
	click(t, tt, settle, "Send report")
	if sent, _, _ := f.calls(); len(sent) != 0 {
		t.Fatal("sent with no words")
	}
	click(t, tt, settle, "Cancel")
	if _, gone, _ := f.calls(); len(gone) != 1 || gone[0] != strings.Repeat("u", 32) {
		t.Fatalf("the empty report was kept: %q", gone)
	}
	click(t, tt, settle, "More", "Report a problem…", "Report note")
	tt.Type("the wall froze")
	settle()
	click(t, tt, settle, "Send report")
	wait("sent", func() bool { return tt.HasText("Sent — tracked as uuuuuuuu. Thank you.") })
	if sent, _, mode := f.calls(); len(sent) != 1 || sent[0] != strings.Repeat("u", 32)+"|the wall froze" || mode != "" {
		t.Fatalf("sent %q mode %q", sent, mode)
	}
}
