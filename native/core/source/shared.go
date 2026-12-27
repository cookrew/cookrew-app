package source

// ONE IMPLEMENTATION FOR EVERY DOOR.
//
// Shared is what a machine serves every door the same way: the operations of these
// interfaces are implemented once, on Remote, against the machine's HTTP API, and Owner has
// them by holding a Remote on its own door (own.go) and not by a channel of its own. So the
// desktop's own machine, another machine entered on the desktop, and any machine on a phone
// or the console run the same code for them, down to the route the daemon answers.
//
// To serve an operation through every door:
//
//  1. the daemon answers it on an HTTP route (src/main/mobile-api.ts), and what the owner's
//     window must have differently is asked there, once (owner-door.ts · fromOwnerDoor);
//  2. Remote implements it;
//  3. its interface is named here, and Owner's own method for it is deleted.
//
// ledger_test.go holds every operation of Owner and Remote against this list: one that
// exists on both and is not here, or on one side only, is there with its reason, or the
// test fails.
type Shared interface {
	ArtifactDesk
	CardLaunch
	CardRoutes
	Desk
	Doors
	EndpointAccess
	EventQuery
	FileSending
	GitReader
	Handoffs
	History
	HitlBook
	Lanes
	LaunchSettings
	LooseBook
	MagpieSwitches
	Makers
	Metrics
	Nodes
	Notifications
	OlderTurnPages
	Pictures
	Prompting
	Renamer
	ReplyReader
	RoleBook
	Roles
	Roster
	Routing
	RoutingAgents
	SandboxShare
	Secrets
	Serve
	SetupLines
	ShareDevices
	SimpleMode
	SkinPicker
	Stopping
	Strays
	Teams
	Telemetry
	TerminalSessions
	Translator
	Tuning
	TurnSearch
	TurnTails
	TurnTailValidator
	Turns
	Watch
	Wiring
	Workdirs
	WorkspaceCreate
	WorkspaceDirectories
	WorkspaceRemoval
	WorkspaceWall
}

// Own is this machine as every other device reads it (a Remote on the own door): what
// Shared's operations run on, and where a caller asks a route Owner has no method for.
func (o *Owner) Own() *Remote { return o.own }
