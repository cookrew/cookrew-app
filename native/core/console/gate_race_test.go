package console

import (
	"context"
	"testing"
	"time"
)

// slowWays answers the ask for the ways in only when released.
type slowWays struct{ release chan struct{} }

func (s slowWays) Get(context.Context, string) Answer { return Answer{Status: 404} }
func (s slowWays) Post(context.Context, string, any) Answer {
	<-s.release
	return Answer{Status: 200, Body: []byte(`{"passkey":false,"password":true}`)}
}

// A PASS THAT ARRIVES WHILE THE GATE IS STILL ASKING FOR THE WAYS IN KEEPS IT OPEN
// (seen 12-08 in the phone app): signing in started a check with no pass, which went to
// ask the registry; the pass the sign-in brought opened the gate; then the slow ask came
// back and closed it again, so the page said "Prove it's you" until the app restarted.
func TestAPassOutrunsTheAskForTheWaysIn(t *testing.T) {
	now := time.Date(2026, 12, 8, 22, 0, 0, 0, time.UTC)
	ways := slowWays{release: make(chan struct{})}
	grants := KVGrants{&MemKV{}}
	g := NewGate(GateDeps{
		Registry:  ways,
		DeviceID:  func(context.Context) (string, error) { return "dev-1", nil },
		Grants:    grants,
		Now:       func() time.Time { return now },
		AfterFunc: func(time.Duration, func()) func() bool { return func() bool { return true } },
	})
	asked := make(chan struct{})
	go func() { g.Check(context.Background()); close(asked) }()
	time.Sleep(50 * time.Millisecond) // the check is out asking
	g.Took(context.Background(), Grant{Grant: "g-1", Exp: float64(now.Add(12 * time.Hour).UnixMilli()), DeviceID: "dev-1"})
	close(ways.release)
	<-asked
	if st := g.Get(); st.Status != "open" {
		t.Fatalf("the gate is %+v after the pass arrived", st)
	}
}
