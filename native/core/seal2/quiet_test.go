package seal2

import (
	"testing"
	"time"
)

func TestAQuietSessionPingsLess(t *testing.T) {
	at := time.Now()
	c := &Conn{lastHeard: at, lastPing: at, lastBusy: at}
	due := func(after time.Duration) bool { return c.pingDue(at.Add(after)) }
	if due(19*time.Second) || !due(20*time.Second) {
		t.Fatal("a busy session pings every 20 s")
	}
	// Nothing but a beat every 40 s, each acked as it is heard.
	at = at.Add(2 * time.Minute)
	c.lastHeard, c.lastPing = at, at.Add(-time.Minute)
	if due(40 * time.Second) {
		t.Fatal("a quiet session pinged though it hears its beats")
	}
	if !due(45 * time.Second) {
		t.Fatal("a quiet session that hears nothing never pinged")
	}
}
