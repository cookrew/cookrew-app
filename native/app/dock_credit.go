package app

import (
	"fmt"
	"math"

	"github.com/egoist/mygo/ui"
)

// MachineCredit is shared/fleet.ts · MachineCredit: today's Cookrew Cloud model
// credit as a sandbox reads it with its own pass. No client holds the pass.
type MachineCredit struct {
	Used   float64 `json:"used"`
	Daily  float64 `json:"daily"`
	Paused bool    `json:"paused"`
}

// creditLowShare: from here on the credit reads as a warning.
const creditLowShare = 0.9

// creditBack is when the day's credit comes back (the gateway's day turns at midnight, UTC+8).
const creditBack = "back 00:00 Beijing"

// creditWords is a machine's credit on its dock line, and its tone ("calm",
// "warn", "hot"); "" where the machine says none.
func creditWords(c *MachineCredit) (string, string) {
	switch {
	case c == nil || c.Daily <= 0:
		return "", "calm"
	case c.Paused:
		return "models paused · " + creditBack, "hot"
	case c.Used >= c.Daily:
		return "credit used up · " + creditBack, "hot"
	}
	share := c.Used / c.Daily
	tone := "calm"
	if share >= creditLowShare {
		tone = "warn"
	}
	// Floored: 99.9% is not "100% used" while a turn can still run.
	return fmt.Sprintf("credit %d%% used", int(math.Floor(math.Max(share, 0)*100))), tone
}

// creditOf is the credit a machine's snapshot says, nil when it is not read or says none.
func creditOf(m *Machine) *MachineCredit {
	if m == nil || m.Snapshot == nil {
		return nil
	}
	return m.Snapshot.Machine.Credit
}

// creditInk is a tone's colour on the dock line (the gauges' own: warn in the seal's text, hot in the waiting red).
func creditInk(k Ink, tone string) ui.Color {
	switch tone {
	case "warn":
		return k.SealText
	case "hot":
		return k.Wait
	}
	return k.Muted
}
