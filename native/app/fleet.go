package app

import (
	"encoding/json"
	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/source"
	"sort"
	"time"
)

// The zoom view's data: one FleetSnapshot per machine (src/shared/fleet.ts),
// this machine's from its own feed, the others' from theirs.

type FleetAttachment struct {
	ID     string  `json:"id"`
	Kind   string  `json:"kind"` // note | browser
	Title  string  `json:"title"`
	Host   *string `json:"host,omitempty"`
	Tabs   int     `json:"tabs,omitempty"`
	Shared bool    `json:"shared"`
}

// FleetLastReply is an offline agent's newest reply as its machine's ledger has it (shared/fleet.ts ·
// FleetLastReply). Told it, a view does not ask the ledger whether the reply was read (slip_told.go).
type FleetLastReply struct {
	// EndedAt is when the reply ended, on the machine's clock; nil when the agent never answered with words.
	EndedAt *float64 `json:"endedAt,omitempty"`
	// Seen is whether its person's read of it is kept.
	Seen bool `json:"seen,omitempty"`
}

type FleetAgent struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Harness string  `json:"harness"`
	Orch    bool    `json:"orch"`
	Phase   string  `json:"phase"` // idle thinking waiting replied offline
	Task    *string `json:"task"`
	Reply   *string `json:"reply"`
	Status  *string `json:"status"`
	// PhaseSince is when it came to its phase, on that machine's clock (shared/fleet.ts).
	PhaseSince *float64 `json:"phaseSince"`
	// SaidAt is when its last message was said (shared/fleet.ts · saidAt); nil when it never spoke, or from an older machine.
	SaidAt *float64 `json:"saidAt,omitempty"`
	// Said is that message's first line, SaidBy "prompt" when it was said to the agent and not answered yet.
	Said   string `json:"said,omitempty"`
	SaidBy string `json:"saidBy,omitempty"`
	// Turns is how many it has completed (shared/fleet.ts · turns).
	Turns int `json:"turns"`
	// Failure is why its last turn failed, while it rests on it (shared/fleet.ts · failure).
	Failure *source.TurnFailure `json:"failure,omitempty"`
	// GoesOnAt, beside a failure, is when its own schedule wakes it (shared/fleet.ts · goesOnAt); nil when nothing will.
	GoesOnAt *float64 `json:"goesOnAt,omitempty"`
	// Stopped is a last turn its person stopped, while it rests on it (shared/fleet.ts · stopped).
	Stopped     bool              `json:"stopped,omitempty"`
	Attachments []FleetAttachment `json:"attachments"`
	// MadeBy is the room member who made it (shared/fleet.ts · madeBy); "" for the owner's own.
	MadeBy string `json:"madeBy,omitempty"`
	// LastReply is its newest reply and whether it was read, while offline (shared/fleet.ts · lastReply);
	// nil in any other phase, before its machine has read the ledger, and from an older machine.
	LastReply *FleetLastReply `json:"lastReply,omitempty"`
}

type FleetCounts struct {
	Agents   int `json:"agents"`
	Notes    int `json:"notes"`
	Browsers int `json:"browsers"`
}

type FleetWorkspace struct {
	ID string `json:"id"`
	// Served: a marketplace session's workspace, a customer's (shared/fleet.ts).
	Served bool              `json:"served"`
	Name   string            `json:"name"`
	Icon   *string           `json:"icon"`
	State  string            `json:"state"` // focused | background
	Agents []FleetAgent      `json:"agents"`
	Loose  []FleetAttachment `json:"loose"`
	Newest *FleetAttachment  `json:"newest,omitempty"`
	Counts FleetCounts       `json:"counts"`
	// Slots is the crew as the hand arranged it, on the machine (shared/crew-slots.ts · zoom/slots.go).
	Slots map[string]string `json:"slots,omitempty"`
}

type MachineProfile struct {
	Kind  string `json:"kind"` // laptop desktop server phone …
	Label string `json:"label"`
	OS    string `json:"os"`
}

type FleetSnapshot struct {
	V   int `json:"v"`
	Rev int `json:"rev"`
	// At is when the snapshot was taken, on that machine's clock.
	At      float64 `json:"at"`
	Machine struct {
		Name       string         `json:"name"`
		AppVersion *string        `json:"appVersion"`
		Profile    MachineProfile `json:"profile"`
		// Credit is today's model credit, said only by a machine that spends it (dock_credit.go).
		Credit *MachineCredit `json:"credit,omitempty"`
	} `json:"machine"`
	FocusedWorkspaceID *string          `json:"focusedWorkspaceId"`
	Workspaces         []FleetWorkspace `json:"workspaces"`
	// short: it is a first part, and what it lacks is still on its way (fleet_parts.go).
	short bool
}

// FleetEvent is one frame of the feed: a snapshot, then deltas.
type FleetEvent struct {
	Mark        string          `json:"mark"`
	Tag         string          `json:"tag"`
	Have        string          `json:"have"`
	At          float64         `json:"at"`
	Type        string          `json:"type"`
	Rev         int             `json:"rev"`
	Snapshot    *FleetSnapshot  `json:"snapshot"`
	WorkspaceID string          `json:"workspaceId"`
	Agent       *FleetAgent     `json:"agent"`
	Workspace   *FleetWorkspace `json:"workspace"`
	// More: the snapshot's resting agents come without some of their words, which the "rest" event
	// after it brings in Workspaces (fleet_parts.go).
	More       bool        `json:"more"`
	Workspaces []fleetRest `json:"workspaces"`
}

// Apply folds an event into a snapshot. False means a gap (the rev is not
// the next one): drop the feed and read it again (fleet.ts).
func (s *FleetSnapshot) Apply(e FleetEvent) bool {
	if e.Type == "snapshot" && e.Snapshot != nil {
		*s = *e.Snapshot
		return true
	}
	if e.Rev != s.Rev+1 {
		return false
	}
	s.Rev = e.Rev
	switch e.Type {
	case "agent":
		for i := range s.Workspaces {
			if s.Workspaces[i].ID != e.WorkspaceID || e.Agent == nil {
				continue
			}
			for j := range s.Workspaces[i].Agents {
				if s.Workspaces[i].Agents[j].ID == e.Agent.ID {
					s.Workspaces[i].Agents[j] = *e.Agent
				}
			}
		}
	case "workspace":
		if e.Workspace == nil {
			return true
		}
		for i := range s.Workspaces {
			if s.Workspaces[i].ID == e.Workspace.ID {
				s.Workspaces[i] = *e.Workspace
				return true
			}
		}
		s.Workspaces = append(s.Workspaces, *e.Workspace)
	case "workspace-gone":
		out := s.Workspaces[:0]
		for _, w := range s.Workspaces {
			if w.ID != e.WorkspaceID {
				out = append(out, w)
			}
		}
		s.Workspaces = out
	case "focus":
		id := e.WorkspaceID
		s.FocusedWorkspaceID = &id
		for i := range s.Workspaces {
			s.Workspaces[i].State = "background"
			if s.Workspaces[i].ID == id {
				s.Workspaces[i].State = "focused"
			}
		}
	}
	return true
}

// Gauges is shared/machine-gauges.ts · MachineGauges (read by p2ParseGauges, drawn by p2GaugeCells).
type Gauges struct {
	At         float64      `json:"at"`
	CPUPercent *float64     `json:"cpuPercent"`
	Memory     *GaugeMemory `json:"memory"`
	Disk       *GaugeDisk   `json:"disk"`
	GPUPercent *float64     `json:"gpuPercent"`
	GPUAbsent  bool         `json:"gpuAbsent"`
}

// GaugeMemory is machine-gauges.ts · GaugeMemory: swap and the kernel's level nil when unread.
type GaugeMemory struct {
	UsedBytes     float64  `json:"usedBytes"`
	TotalBytes    float64  `json:"totalBytes"`
	SwapUsedBytes *float64 `json:"swapUsedBytes"`
	KernelLevel   *float64 `json:"kernelLevel"`
}

// GaugeDisk is machine-gauges.ts · GaugeDisk.
type GaugeDisk struct {
	FreeBytes  float64 `json:"freeBytes"`
	TotalBytes float64 `json:"totalBytes"`
}

// Machine is one row of the devices level.
type Machine struct {
	ID       string         `json:"id"`
	Name     string         `json:"name,omitempty"`
	OS       string         `json:"os,omitempty"`
	Local    bool           `json:"local"`
	Online   bool           `json:"online"`
	SignedIn *bool          `json:"signedIn,omitempty"`
	Snapshot *FleetSnapshot `json:"snapshot"`
	Gauges   *Gauges        `json:"gauges"`
	// Listed is the workspaces the registry knows by name, for a machine not read.
	Listed []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"listed,omitempty"`
	// Reading: a read of it is under way and none has answered yet.
	Reading bool `json:"-"`
	// Said is what the console's page says on its screen instead (ConsoleDevicesView.tsx · sayOf).
	Said string `json:"-"`
	// Caption is the console's words under its name (machine-view.ts · deviceCaption); "" draws the desktop's.
	Caption string `json:"-"`
	// sandboxDevice: the registry marks it a sandbox device (AccountMachine.Sandbox): its card may offer SHARE (p6_rooms_devices.go).
	sandboxDevice bool
	// lastSeen is when the registry last heard from it (ms, AccountMachine.LastSeenAt); 0 unknown.
	lastSeen float64
	// NoReading: its gauges were asked for and nothing readable came (gauge-row.tsx · null).
	NoReading bool `json:"-"`
	// GaugesWaiting: online, its gauges asked for and not answered yet (gauge-row.tsx · undefined).
	GaugesWaiting bool `json:"-"`
}

// AccountMachine is a row of the account's desktops (shared/zoom-fleet.ts).
type AccountMachine struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Online     bool            `json:"online"`
	LastSeenAt *float64        `json:"lastSeenAt"`
	SignedIn   *bool           `json:"signedIn"`
	Profile    *MachineProfile `json:"profile"`
	Current    bool            `json:"current"`
	Workspaces []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"workspaces"`
	// Sandbox is the registry's mark on a sandbox device (shared/zoom-fleet.ts · SandboxMark).
	Sandbox *struct {
		By       string  `json:"by"`
		At       float64 `json:"at"`
		HostedBy *struct {
			Account string `json:"account"`
			OrderID string `json:"orderId"`
		} `json:"hostedBy"`
	} `json:"sandbox"`
}

// nameOf is a machine's name: its own feed's, else the registry's, else its id.
func (m *Machine) nameOf() string {
	if m.Snapshot != nil && m.Snapshot.Machine.Name != "" {
		return m.Snapshot.Machine.Name
	}
	if m.Name != "" {
		return m.Name
	}
	return m.ID
}

// Says is what a machine's screen says where it shows no workspaces
// (machine-why.ts · machineSays, on the desktop), or "" when it is read.
func (m *Machine) Says() string {
	if m.Said != "" {
		return m.Said
	}
	if m.notResponding() {
		return notRespondingWords(m.lastSeen, time.Now())
	}
	name := m.nameOf()
	if !m.Online && m.SignedIn != nil && !*m.SignedIn {
		step := "Run cookrew login on it"
		if m.OS == "darwin" || m.OS == "win32" {
			step = "Open Cookrew on it and sign in"
		}
		return name + " is signed out. " + step + "."
	}
	if !m.Online {
		return "Open Cookrew on " + name + "."
	}
	if m.Snapshot != nil {
		return ""
	}
	if m.Reading {
		return "Reading…"
	}
	return "Not answering yet."
}

// Fixture is the demo cast, as the React renderer once answered it.
type Fixture struct {
	Machines []Machine       `json:"machines"`
	Canvas   json.RawMessage `json:"canvas"`
	Activity []Activity      `json:"activity"`
}

// InkStatus is the face a feed phase draws (ink-status.ts · OF_TURN).
func InkStatus(phase string) string {
	switch phase {
	case "thinking":
		return "working"
	case "replied":
		return "done"
	case "waiting", "offline":
		return phase
	}
	return "idle"
}

// StatusWord is the word under a face (ink-status.ts · WORD_OF).
func StatusWord(status string) string {
	return map[string]string{"idle": "resting", "working": "working", "waiting": "needs you", "failed": "failed", "done": "done", "offline": "offline"}[status]
}

// agentWord is an agent's state in a word: "stopped", not "done", over a turn its person stopped.
func agentWord(a FleetAgent, status string) string {
	if a.Stopped && status == "done" {
		return "stopped"
	}
	return StatusWord(status)
}

// statusRank is ink-status.ts · STATUS_RANK: what wants the owner first.
var statusRank = map[string]int{"waiting": 0, "failed": 1, "done": 2, "working": 3, "idle": 4, "offline": 5}

// ByStatus orders agents as the renderer's rows do (ink-status.ts · byStatus):
// by what their face says, then as they were.
func ByStatus(agents []FleetAgent) []FleetAgent {
	out := append([]FleetAgent(nil), agents...)
	sort.SliceStable(out, func(i, j int) bool { return statusRank[InkStatus(out[i].Phase)] < statusRank[InkStatus(out[j].Phase)] })
	return out
}

// notResponding: another account sandbox the registry has not heard from. Its order may still
// say ready (nothing tells the registry a sandbox died, owner 12-20 L455): it is not a working
// sandbox, is not entered, and its Remove stays one press away.
func (m *Machine) notResponding() bool {
	return m.sandboxDevice && !m.Local && !m.Online
}

// notRespondingWords is a dead sandbox's line: since when it was last heard from (console.NotRespondingWords).
func notRespondingWords(lastSeen float64, now time.Time) string {
	return console.NotRespondingWords(lastSeen, now)
}
